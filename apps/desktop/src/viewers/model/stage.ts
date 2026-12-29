// Draws a model with WebGL 2 and nothing else. The first pass writes the lit colour of every pixel and whose it is; the second one
// draws the edges, the selection and the shade between things that are close. What is under the pointer, and how much of a residue
// can be seen, is read from the first pass.
import type { Rgb } from "@/design-system/colour";
import type { Range } from "../structure/elements";
import { has } from "../structure/selection";
import { type Camera, eyeOf, type Size } from "./camera";
import { CARBON, type Shape } from "./shape";

export const SELECTED = 1;
export const HOVERED = 2;
/** Not measured: its colour is broken up by dots, as its edge is in the drawing. */
export const UNMEASURED = 4;
/** Selected too, but in another copy than the one that the person is on. */
export const ALSO = 8;
/** It is not the record: it has no value, and its colour says nothing. */
export const OTHER = 16;

/** Its atoms have the colours of their elements where they are drawn one by one: no value is told by its colour. */
export const ATOMS = 32;

export type Tones = {
	ground: Rgb;
	words: Rgb;
	edge: Rgb;
	plain: Rgb;
	/** Those of the elements, in the order of `TINTED`, and the last one that of carbon. */
	elements: readonly Rgb[];
};

/**
 * For each residue its colour and its marks, by the position that it is in the record, if it is one. The values are the colours of the
 * positions, none where nothing was measured; without them no track is shown, and nothing is missing.
 */
export function coloursOf(
	positions: readonly (number | undefined)[],
	tones: Tones,
	{
		values,
		withElements = true,
		selected,
		isAlso,
		hovered,
		beside,
		close,
	}: {
		values?: readonly (Rgb | undefined)[];
		/** Without values the atoms of the record have the colours of their elements. */
		withElements?: boolean;
		selected: readonly Range[];
		/** Whether this residue is of another copy than the one that the person is on. */
		isAlso?: (residue: number) => boolean;
		/** What a click would take, by residue. */
		hovered?: ReadonlySet<number>;
		/** What is selected and is not the record, by residue. */
		beside?: ReadonlySet<number>;
		/** What is measured, by residue, where no value is told by a colour: there its elements are. */
		close?: ReadonlySet<number>;
	},
): Uint8Array {
	const out = new Uint8Array(positions.length * 4);
	for (const [i, position] of positions.entries()) {
		// What is not the record stands back where no colour tells its atoms apart: beside values the red of an oxygen would be taken for one.
		if (position === undefined) {
			const marks =
				OTHER |
				(withElements && !values ? ATOMS : 0) |
				(beside?.has(i) ? SELECTED : 0) |
				(hovered?.has(i) ? HOVERED : 0);
			out.set([...tones.edge, marks], i * 4);
			continue;
		}
		const value = values?.[position - 1];
		const marks =
			(values ? (value ? 0 : UNMEASURED) : withElements ? ATOMS : 0) |
			(close?.has(i) ? ATOMS : 0) |
			(has(selected, position) ? (isAlso?.(i) ? ALSO : SELECTED) : 0) |
			(hovered?.has(i) ? HOVERED : 0);
		// Without a track it has the tone of the words: that of a base in the drawing is too near to the ground without its edge.
		out.set([...(value ?? tones.plain), marks], i * 4);
	}
	return out;
}

/** Drawn at twice the size that the screen has and then scaled down by the browser: that is what makes the edges smooth. */
const FINER = 2;
/** What stands so far behind what crosses it, in ångströms, leaves a gap. */
const GAP = 6;
/** A screen with still more pixels has finer ones than anybody sees. */
const FINEST = 2;
const MOST_PIXELS = 7e6;
/** Residues in a row of the table of colours. */
const ROW = 1024;

/** Close up what lies behind the thing that is looked at stands back: how far, from none to all of it. */
const FADES = `
uniform float reach, close, front;
float behind(float near) { return close * smoothstep(0.15, 1.4, (front - near) / reach); }`;
/** Never less than this, in ångströms: a base and what it is paired with are one thing. */
const NEAR_BY = 14;
/** What is behind goes so far into the ground; and where its colour is a value less, which would be taken for another one. */
const FADED = 0.7;
const FADED_VALUE = 0.35;

const SOLID = {
	corner: `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 place;
layout(location=1) in vec3 normal;
layout(location=2) in float owner;
layout(location=3) in float tint;
uniform mat3 turn;
uniform vec3 at;
uniform vec2 pane;
uniform float scale, eye, radius;
uniform sampler2D paint;
out vec3 lean;
out float near;
flat out vec4 colour;
flat out int whose;
flat out int element;
void main() {
	vec3 seen = (place - at) * turn;
	lean = normal * turn;
	near = seen.z;
	whose = int(owner + 0.5);
	element = int(tint + 0.5);
	colour = texelFetch(paint, ivec2(whose % ${ROW}, whose / ${ROW}), 0);
	gl_Position = vec4(seen.xy * scale * 2.0 / pane, radius / eye - seen.z / radius, 1.0 - seen.z / eye);
}`,
	pixel: `#version 300 es
precision highp float;
precision highp int;
in vec3 lean;
in float near;
flat in vec4 colour;
flat in int whose;
flat in int element;
uniform vec3 ground, edge;
uniform vec3 elements[${CARBON}];
uniform float radius, finer;${FADES}
layout(location=0) out vec4 lit;
layout(location=1) out vec4 owner;
void main() {
	vec3 n = normalize(lean);
	int marks = int(colour.a * 255.0 + 0.5);
	vec3 base = element > 0 && (marks & ${ATOMS}) != 0 ? elements[element - 1] : colour.rgb;
	if ((marks & ${UNMEASURED}) != 0) {
		vec2 cell = mod(gl_FragCoord.xy / finer, 5.0) - 2.5;
		base = mix(edge, ground, smoothstep(1.0, 1.4, length(cell)) * 0.82);
	}
	float light = max(dot(n, normalize(vec3(-0.35, 0.55, 0.78))), 0.0);
	float back = max(dot(n, normalize(vec3(0.5, -0.6, 0.35))), 0.0);
	vec3 shown = base * (0.74 + 0.34 * light + 0.06 * back);
	// What is farther away fades into the ground: little where the colour is a value, and most of what is not the record.
	float most = (marks & ${OTHER}) != 0 ? 0.7 : 0.3;
	bool isChosen = (marks & ${SELECTED | ALSO}) != 0;
	shown = mix(shown, ground, max(most * smoothstep(0.75, -1.0, near / radius), isChosen ? 0.0 : ((marks & ${ATOMS}) != 0 ? ${FADED} : ${FADED_VALUE}) * behind(near)));
	lit = vec4(min(shown, vec3(1.0)), 1.0);
	int number = whose + 1;
	owner = vec4(float(number & 255), float((number >> 8) & 255), float(number >> 16), float(marks)) / 255.0;
}`,
};
const OVER = {
	corner: `#version 300 es
void main() {
	vec2 at = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
	gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0);
}`,
	pixel: `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D lit, owner, depth;
uniform vec3 ground, words, edge;
uniform float radius, eye, finer, scale, edged;${FADES}
uniform int marked;
out vec4 shown;
ivec2 last;
ivec2 inside(vec2 at) { return clamp(ivec2(at), ivec2(0), last); }
int marksAt(vec2 at) { return int(texelFetch(owner, inside(at), 0).a * 255.0 + 0.5); }
/** Towards the person, in ångströms; very far away where there is nothing. */
float nearAt(vec2 at) {
	float z = texelFetch(depth, inside(at), 0).r;
	if (z >= 1.0) return -4.0 * radius;
	float n = z * 2.0 - 1.0;
	return (n - radius / eye) / (n / eye - 1.0 / radius);
}
void main() {
	last = textureSize(lit, 0) - 1;
	vec2 at = gl_FragCoord.xy;
	vec4 own = texelFetch(owner, ivec2(at), 0);
	bool isThere = own.r + own.g + own.b > 0.0;
	vec3 colour = isThere ? texelFetch(lit, ivec2(at), 0).rgb : ground;
	float near = 0.0;
	if (isThere) {
		near = nearAt(at);
		// Darker where something close stands before it.
		float shade = 0.0;
		float reach = clamp(5.0 * scale * finer, 5.0, 70.0);
		for (int i = 0; i < 16; i++) {
			float angle = float(i) * 2.399963;
			float far = reach * sqrt((float(i) + 0.5) / 16.0);
			float before = nearAt(at + far * vec2(cos(angle), sin(angle))) - near;
			shade += smoothstep(0.6, 3.0, before) * (1.0 - smoothstep(9.0, 16.0, before));
		}
		colour *= 1.0 - 0.34 * shade / 16.0 * 1.6;
	}
	// The edge of what stands before something farther away.
	if (isThere) {
		float step = 0.0;
		for (int i = 0; i < 4; i++) {
			vec2 to = i == 0 ? vec2(1, 0) : i == 1 ? vec2(-1, 0) : i == 2 ? vec2(0, 1) : vec2(0, -1);
			step = max(step, near - nearAt(at + to * finer * 0.9));
		}
		colour = mix(colour, mix(edge, ground, ${FADED} * behind(near)), edged * smoothstep(1.2, 3.0, step));
	}
	// And a gap in what is much farther away than what crosses before it: that shows which of them is in front.
	float gap = 0.0;
	if (isThere)
		for (int i = 0; i < 16; i++) {
			vec2 to = vec2(cos(float(i) * 0.3926991), sin(float(i) * 0.3926991)) * finer;
			if (nearAt(at + to * 2.4) - near > float(${GAP})) gap = 1.0;
		}
	if (gap > 0.0) colour = ground;
	int marks = int(own.a * 255.0 + 0.5);
	bool isIn = isThere && (marks & ${SELECTED}) != 0;
	bool isOver = isThere && (marks & ${HOVERED}) != 0;
	bool isAlso = isThere && (marks & ${ALSO}) != 0;
	float line = 0.0, casing = 0.0, thin = 0.0, also = 0.0, beside = 0.0;
	// Without a graphics card this is most of the work, and most pictures have none of these lines.
	if (marked != 0) for (int i = 0; i < 16; i++) {
		vec2 to = vec2(cos(float(i) * 0.3926991), sin(float(i) * 0.3926991)) * finer;
		if ((marked & ${SELECTED | ALSO}) != 0) {
			int next = marksAt(at + to * 1.1);
			int second = marksAt(at + to * 2.2);
			if (!isIn) {
				if (((next | second) & ${SELECTED}) != 0) line = 1.0;
				if ((marksAt(at + to * 3.3) & ${SELECTED}) != 0) casing = 1.0;
			} else if ((next & ${SELECTED}) == 0) casing = 1.0;
			if (!isAlso && (next & ${ALSO}) != 0) beside = 1.0;
			if (!isAlso && (second & ${ALSO}) != 0) also = 1.0;
		}
		if ((marked & ${HOVERED}) != 0 && !isOver && (marksAt(at + to * 1.2) & ${HOVERED}) != 0) thin = 1.0;
	}
	// Its colour is a value, and stays as it is.
	if (thin > 0.0) colour = mix(colour, words, 0.8);
	// As the line of what is selected, with its gap, but thin and with less light; what is pointed at has none of the gap.
	if (beside > 0.0) colour = ground;
	else if (also > 0.0) colour = mix(ground, words, 0.72);
	if (casing > 0.0) colour = ground;
	if (line > 0.0) colour = words;
	shown = vec4(colour, 1.0);
}`,
};

function programOf(
	gl: WebGL2RenderingContext,
	{ corner, pixel }: typeof SOLID,
) {
	const program = gl.createProgram();
	for (const [kind, text] of [
		[gl.VERTEX_SHADER, corner],
		[gl.FRAGMENT_SHADER, pixel],
	] as const) {
		const shader = gl.createShader(kind);
		if (!shader) throw new Error("WebGL gives no shader");
		gl.shaderSource(shader, text);
		gl.compileShader(shader);
		gl.attachShader(program, shader);
		gl.deleteShader(shader);
	}
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
		const why = gl
			.getAttachedShaders(program)
			?.map((shader) => gl.getShaderInfoLog(shader));
		throw new Error(
			`WebGL: ${gl.getProgramInfoLog(program)} ${why?.join(" ")}`,
		);
	}
	const places = new Map<string, WebGLUniformLocation | null>();
	return {
		program,
		at: (name: string) => {
			if (!places.has(name))
				places.set(name, gl.getUniformLocation(program, name));
			return places.get(name) ?? null;
		},
	};
}
type Program = ReturnType<typeof programOf>;

/** What the first pass writes to. */
type Target = {
	lit: WebGLTexture;
	owner: WebGLTexture;
	depth: WebGLTexture;
	frame: WebGLFramebuffer;
	wide: number;
	high: number;
	/** Its pixels for one of the pane. */
	finer: number;
};

export type Look = {
	camera: Camera;
	size: Size;
	radius: number;
	tones: Tones;
	/** From where on something lies behind what is looked at, in ångströms from the middle: that itself where it is not given. */
	front?: number;
};

/**
 * The drawings that no view has now. A window has only so many, and in some one that was given up counts until much later: with each view
 * that is opened and closed another one would be made, until the system takes away one that is still looked at.
 */
const resting: Stage[] = [];

export class Stage {
	private readonly gl: WebGL2RenderingContext;
	private readonly solid: Program;
	private readonly over: Program;
	private readonly shapes: WebGLVertexArrayObject;
	private readonly paint: WebGLTexture;
	/** What is shown, and what is only looked at in small: one never takes the place of the other. */
	private readonly large: Target;
	private readonly small: Target;
	/** The largest picture that this graphics card can draw, in its pixels. */
	private readonly widest: number;
	private buffers: WebGLBuffer[] = [];
	private corners = 0;
	/** Which of the lines round residues there are to draw. */
	private marked = 0;
	private shown: Shape | undefined;

	/** Nothing where this window has no WebGL 2. */
	static on(canvas: HTMLCanvasElement): Stage | undefined {
		const gl = canvas.getContext("webgl2", {
			alpha: false,
			antialias: false,
			depth: false,
			// A picture of the window has the model in it, too.
			preserveDrawingBuffer: true,
		});
		return gl && !gl.isContextLost() ? new Stage(canvas, gl) : undefined;
	}

	/** One that another view has left, if there is one that can still be drawn on. */
	static rested(): Stage | undefined {
		let one = resting.pop();
		while (one?.gl.isContextLost()) one = resting.pop();
		return one;
	}

	private constructor(
		readonly canvas: HTMLCanvasElement,
		gl: WebGL2RenderingContext,
	) {
		this.gl = gl;
		this.widest = gl.getParameter(gl.MAX_TEXTURE_SIZE);
		this.solid = programOf(gl, SOLID);
		this.over = programOf(gl, OVER);
		this.shapes = gl.createVertexArray();
		this.paint = this.texture();
		this.large = this.target(FINER);
		this.small = this.target(1);
	}
	private target(finer: number): Target {
		return {
			lit: this.texture(),
			owner: this.texture(),
			depth: this.texture(),
			frame: this.gl.createFramebuffer(),
			wide: 0,
			high: 0,
			finer,
		};
	}
	private texture() {
		const { gl } = this;
		const texture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, texture);
		for (const [name, value] of [
			[gl.TEXTURE_MIN_FILTER, gl.NEAREST],
			[gl.TEXTURE_MAG_FILTER, gl.NEAREST],
			[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
			[gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
		])
			gl.texParameteri(gl.TEXTURE_2D, name, value);
		return texture;
	}

	/** A buffer that is deleted stays for as long as a list of shapes has it, but for the list that is at hand then. */
	private empties() {
		const { gl } = this;
		gl.bindVertexArray(this.shapes);
		for (const buffer of this.buffers) gl.deleteBuffer(buffer);
		gl.bindVertexArray(null);
		this.buffers = [];
	}
	/** What is drawn. The same one again costs nothing. */
	shape(shape: Shape) {
		if (this.shown === shape) return;
		this.shown = shape;
		const { places, normals, owners, tints, corners } = shape;
		const { gl } = this;
		this.empties();
		gl.bindVertexArray(this.shapes);
		this.buffers = [places, normals, owners, tints].map((data, i) => {
			const buffer = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
			gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
			gl.enableVertexAttribArray(i);
			gl.vertexAttribPointer(
				i,
				i < 2 ? 3 : 1,
				data === tints ? gl.UNSIGNED_BYTE : gl.FLOAT,
				false,
				0,
				0,
			);
			return buffer;
		});
		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.STATIC_DRAW);
		this.buffers.push(buffer);
		gl.bindVertexArray(null);
		this.corners = corners.length;
	}

	/** Four numbers for each residue: its colour, and its marks. */
	paints(colours: Uint8Array) {
		const { gl } = this;
		this.marked = 0;
		for (let i = 3; i < colours.length; i += 4) this.marked |= colours[i];
		this.marked &= SELECTED | ALSO | HOVERED;
		const rows = Math.max(1, Math.ceil(colours.length / 4 / ROW));
		const all = new Uint8Array(rows * ROW * 4);
		all.set(colours);
		gl.bindTexture(gl.TEXTURE_2D, this.paint);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			ROW,
			rows,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			all,
		);
	}

	private sized(to: Target, { width, height }: Size, finer: number) {
		const { gl } = this;
		const wide = Math.max(1, Math.round(width * finer));
		const high = Math.max(1, Math.round(height * finer));
		to.finer = finer;
		if (to.wide === wide && to.high === high) return;
		[to.wide, to.high] = [wide, high];
		for (const [texture, inner, outer, type] of [
			[to.lit, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
			[to.owner, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
			[to.depth, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT],
		] as const) {
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(gl.TEXTURE_2D, 0, inner, wide, high, 0, outer, type, null);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
		for (const [place, texture] of [
			[gl.COLOR_ATTACHMENT0, to.lit],
			[gl.COLOR_ATTACHMENT1, to.owner],
			[gl.DEPTH_ATTACHMENT, to.depth],
		] as const)
			gl.framebufferTexture2D(gl.FRAMEBUFFER, place, gl.TEXTURE_2D, texture, 0);
		gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
	}

	private solids(to: Target, look: Look) {
		const { gl, solid } = this;
		const { camera, size, tones } = look;
		gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
		gl.viewport(0, 0, to.wide, to.high);
		gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
		gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
		gl.clearBufferfv(gl.DEPTH, 0, [1]);
		gl.enable(gl.DEPTH_TEST);
		this.takes(solid);
		// By columns: the rows of the turn, since the place is multiplied from the left.
		gl.uniformMatrix3fv(solid.at("turn"), false, camera.turn.flat());
		gl.uniform3fv(solid.at("at"), camera.at as unknown as number[]);
		gl.uniform2f(solid.at("pane"), size.width, size.height);
		gl.uniform1f(solid.at("scale"), camera.scale);
		this.common(solid, look, to.finer);
		gl.uniform3fv(
			solid.at("elements"),
			tones.elements.flat().map((one) => one / 255),
		);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.paint);
		gl.uniform1i(solid.at("paint"), 0);
		gl.bindVertexArray(this.shapes);
		gl.drawElements(gl.TRIANGLES, this.corners, gl.UNSIGNED_INT, 0);
		gl.bindVertexArray(null);
		gl.disable(gl.DEPTH_TEST);
	}
	private takes({ program }: Program) {
		// biome-ignore lint/correctness/useHookAtTopLevel: a function of WebGL, and no hook
		this.gl.useProgram(program);
	}
	private common(
		program: Program,
		{ camera, size, radius, tones, front = 0 }: Look,
		finer: number,
	) {
		const { gl } = this;
		// Half of what the pane shows; and only where that is less than all of the model.
		const half = Math.max(size.width, size.height) / 2 / camera.scale;
		const reach = Math.max(NEAR_BY, half);
		gl.uniform1f(program.at("reach"), reach);
		gl.uniform1f(program.at("front"), front);
		gl.uniform1f(
			program.at("close"),
			Math.min(1, Math.max(0, 1.5 - (1.5 * reach) / radius)),
		);
		// The middle can be at the edge of the model, and then the other edge is twice as far away.
		gl.uniform1f(program.at("radius"), 2 * radius);
		gl.uniform1f(program.at("eye"), eyeOf(radius));
		gl.uniform1f(program.at("finer"), finer);
		for (const name of ["ground", "words", "edge"] as const)
			gl.uniform3fv(
				program.at(name),
				tones[name].map((one) => one / 255),
			);
	}

	/** How strong the edges are: what is only a few pixels thick would be all edge, and its colour could not be seen. */
	private edged(scale: number) {
		const pixels = 2 * (this.shown?.thick ?? 1) * scale;
		return 0.3 + 0.55 * Math.min(1, Math.max(0, (pixels - 1.5) / 2.5));
	}

	draw(look: Look) {
		const { gl, over, large, canvas } = this;
		const { width, height } = look.size;
		if (width < 1 || height < 1 || gl.isContextLost()) return;
		this.sized(
			large,
			look.size,
			Math.min(
				FINER * Math.min(FINEST, Math.max(1, devicePixelRatio)),
				Math.sqrt(MOST_PIXELS / (width * height)),
				this.widest / Math.max(width, height),
			),
		);
		const { wide, high } = large;
		if (canvas.width !== wide) canvas.width = wide;
		if (canvas.height !== high) canvas.height = high;
		this.solids(large, look);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, wide, high);
		this.takes(over);
		this.common(over, look, large.finer);
		gl.uniform1i(over.at("marked"), this.marked);
		gl.uniform1f(over.at("scale"), look.camera.scale);
		gl.uniform1f(over.at("edged"), this.edged(look.camera.scale));
		(["lit", "owner", "depth"] as const).forEach((name, i) => {
			gl.activeTexture(gl.TEXTURE0 + i);
			gl.bindTexture(gl.TEXTURE_2D, large[name]);
			gl.uniform1i(over.at(name), i);
		});
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}

	private read(from: Target, x = 0, y = 0, wide = from.wide, high = from.high) {
		const { gl } = this;
		const out = new Uint8Array(wide * high * 4);
		gl.bindFramebuffer(gl.FRAMEBUFFER, from.frame);
		gl.readBuffer(gl.COLOR_ATTACHMENT1);
		gl.readPixels(x, y, wide, high, gl.RGBA, gl.UNSIGNED_BYTE, out);
		return out;
	}
	private static ownerIn(pixels: Uint8Array, i: number) {
		return pixels[i] + pixels[i + 1] * 256 + pixels[i + 2] * 65536 - 1;
	}

	/** The residue at this point of the pane, or the nearest one this many pixels round it. */
	at(x: number, y: number, reach: number): number | undefined {
		const { large } = this;
		const middle = Math.round(reach * large.finer);
		const side = 2 * middle + 1;
		const left = Math.round(x * large.finer) - middle;
		const down = large.high - 1 - Math.round(y * large.finer) - middle;
		const pixels = this.read(large, left, down, side, side);
		let nearest = Infinity;
		let found: number | undefined;
		for (let row = 0; row < side; row++)
			for (let column = 0; column < side; column++) {
				const owner = Stage.ownerIn(pixels, (row * side + column) * 4);
				const away = Math.hypot(row - middle, column - middle);
				if (owner < 0 || away >= nearest || away > middle + 0.5) continue;
				nearest = away;
				found = owner;
			}
		return found;
	}

	/** Pixels of the pane that each residue has to itself, as it was last drawn. */
	seen(count: number): Float32Array {
		const { large } = this;
		const out = new Float32Array(count);
		if (large.wide === 0) return out;
		const pixels = this.read(large);
		for (let i = 0; i < pixels.length; i += 4) {
			const owner = Stage.ownerIn(pixels, i);
			if (owner >= 0 && owner < count) out[owner]++;
		}
		return out.map((one) => one / large.finer ** 2);
	}

	private inSmall(look: Look) {
		const { width, height } = look.size;
		this.sized(
			this.small,
			look.size,
			Math.min(1, 200 / Math.max(width, height)),
		);
		this.solids(this.small, look);
		return this.small;
	}
	/** How much of a box of the pane the model fills, from none to all of it. */
	coveredFrom(look: Look) {
		const { wide, high, finer } = this.inSmall(look);
		const pixels = this.read(this.small);
		return (box: { x: number; y: number; width: number; height: number }) => {
			const [left, top] = [box.x, box.y].map((at) =>
				Math.max(0, Math.floor(at * finer)),
			);
			const right = Math.min(wide - 1, Math.floor((box.x + box.width) * finer));
			const foot = Math.min(high - 1, Math.floor((box.y + box.height) * finer));
			let [all, full] = [0, 0];
			for (let row = top; row <= foot; row++)
				for (let column = left; column <= right; column++) {
					all++;
					// WebGL counts its rows from below.
					const at = ((high - 1 - row) * wide + column) * 4;
					if (Stage.ownerIn(pixels, at) >= 0) full++;
				}
			return full / Math.max(1, all);
		};
	}

	/** Nobody looks at it any more: it holds nothing now, and waits for the next view. */
	rests() {
		if (this.gl.isContextLost()) return;
		this.empties();
		this.corners = 0;
		this.shown = undefined;
		this.paints(new Uint8Array());
		for (const target of [this.large, this.small])
			this.sized(target, { width: 1, height: 1 }, 1);
		this.canvas.width = this.canvas.height = 1;
		resting.push(this);
	}
}
