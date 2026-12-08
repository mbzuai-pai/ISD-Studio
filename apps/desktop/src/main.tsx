import { createRoot } from "react-dom/client";
import { ScientificApp } from "./ScientificApp";
import "./workspace.css";
import "./scientific.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
createRoot(root).render(<ScientificApp />);
