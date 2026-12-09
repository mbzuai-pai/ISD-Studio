"""Add CD-HIT-EST or MMseqs2 clusters to a dataset as a group column.

For datasets above the similarity split's work limit: cluster the sequences with an
external tool at the same identity threshold, add each record's cluster as a column,
import that column as the group column and use the group split.

    python examples/bench/cluster_groups.py fasta records.csv records.fasta
    cd-hit-est -i records.fasta -o clusters -c 0.8 -n 5 -G 1 -r 0 -d 0 -M 0 -T 0
    python examples/bench/cluster_groups.py groups records.csv clusters.clstr grouped.csv

The FASTA file names each record by its row number, so any record ID survives the round
trip, and writes T for U. ``groups`` reads a CD-HIT ``.clstr`` file, or the two-column
``<prefix>_cluster.tsv`` (representative, member) of ``mmseqs easy-cluster`` (a
``.clstr`` suffix in any case selects the CD-HIT format). It refuses any name it did
not write, a record listed twice or missing, and a representative that is not its own
member, so a wrong file cannot silently give wrong groups. The new ``cluster`` column
holds the ID of the cluster's representative record.

These tools assign each sequence to one representative. Two sequences in different
clusters can therefore still be as similar as the threshold, which Studio's own
similarity split never allows (it keeps whole connected components together).
"""

import argparse
import csv
import re
from pathlib import Path

NAME = re.compile(r">(\S+?)\.\.\.")


def read(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open(newline="", encoding="utf-8") as stream:
        delimiter = "\t" if path.suffix.lower() in {".tsv", ".tab"} else ","
        reader = csv.DictReader(stream, delimiter=delimiter)
        return list(reader.fieldnames or []), list(reader)


def write_fasta(table: Path, fasta: Path, sequence_column: str) -> None:
    _, rows = read(table)
    with fasta.open("w", encoding="utf-8") as out:
        for i, row in enumerate(rows):
            sequence = "".join(row[sequence_column].split()).upper().replace("U", "T")
            out.write(f">s{i}\n{sequence}\n")


def clusters(path: Path, count: int) -> dict[int, int]:
    """Representative row for every member row, from a .clstr or two-column TSV file.

    Every name must be one this script wrote (s0 to s<count - 1>), no row may be
    listed twice, and every representative must be its own member.
    """

    def row(name: str) -> int:
        match = re.fullmatch(r"s(\d+)", name)
        if match is None or int(match.group(1)) >= count:
            raise ValueError(
                f"{path}: {name!r} is not a record of this table "
                f"(names run from s0 to s{count - 1})"
            )
        return int(match.group(1))

    pairs: list[tuple[int, int]] = []  # (member, representative)
    if path.suffix.lower() == ".clstr":
        members: list[int] = []
        representative = None
        for line in [*path.read_text(encoding="utf-8").splitlines(), ">end"]:
            if line.startswith(">"):
                if members:
                    if representative is None:
                        raise ValueError(f"{path}: a cluster has no representative (*)")
                    pairs += [(m, representative) for m in members]
                members, representative = [], None
            elif line.strip():
                match = NAME.search(line)
                if match is None:
                    raise ValueError(f"{path}: unexpected line {line!r}")
                members.append(row(match.group(1)))
                if line.rstrip().endswith("*"):
                    representative = members[-1]
    else:
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip() and not line.startswith("#"):
                fields = line.split("\t")
                if len(fields) != 2:
                    raise ValueError(
                        f"{path}: expected two tab-separated names: {line!r}"
                    )
                pairs.append((row(fields[1].strip()), row(fields[0].strip())))
    found: dict[int, int] = {}
    for member, representative in pairs:
        if member in found:
            raise ValueError(f"{path}: s{member} is listed more than once")
        found[member] = representative
    for representative in set(found.values()):
        if found.get(representative) != representative:
            raise ValueError(
                f"{path}: representative s{representative} is not its own member"
            )
    return found


def add_groups(
    table: Path, cluster_file: Path, output: Path, id_column: str, column: str
) -> None:
    fields, rows = read(table)
    assigned = clusters(cluster_file, len(rows))
    missing = [rows[i][id_column] for i in range(len(rows)) if i not in assigned]
    if missing:
        raise ValueError(
            f"{cluster_file} does not list every record "
            f"(missing: {missing[:5]}); cluster the FASTA written for this table"
        )
    with output.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(
            stream, fieldnames=fields if column in fields else [*fields, column]
        )
        writer.writeheader()
        for i, row in enumerate(rows):
            writer.writerow({**row, column: rows[assigned[i]][id_column]})


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    fasta = commands.add_parser("fasta", help="write the records as FASTA")
    fasta.add_argument("table", type=Path)
    fasta.add_argument("fasta", type=Path)
    fasta.add_argument("--sequence-column", default="sequence")
    groups = commands.add_parser("groups", help="add the cluster column")
    groups.add_argument("table", type=Path)
    groups.add_argument("clusters", type=Path)
    groups.add_argument("output", type=Path)
    groups.add_argument("--id-column", default="id")
    groups.add_argument("--column", default="cluster")
    args = parser.parse_args(argv)
    if args.command == "fasta":
        write_fasta(args.table, args.fasta, args.sequence_column)
    else:
        add_groups(args.table, args.clusters, args.output, args.id_column, args.column)


if __name__ == "__main__":
    main()
