import { requestUrl } from "obsidian";
import { SpellCheckResult } from "./types";
import { attachOffsets } from "./text-utils";

interface GeminiRawCorrection {
	original: string;
	revised: string;
	comment: string;
	category: string;
}

const CHUNK_SIZE = 4000;
const VALID_CATEGORIES = new Set([
	"GRAMMER",
	"WORD",
	"SPACING",
	"STANDARD",
	"TYPO",
	"FOREIGN_WORD",
	"CONFUSABLE_WORDS",
	"SENTENCE",
	"CONFIRM",
]);

const PROMPT = `You are a Korean spell checker. Analyze the text and return ONLY a JSON array of corrections.

Each item must have:
- "original": exact substring from the input text (must match character-for-character)
- "revised": corrected form
- "comment": brief explanation in Korean
- "category": one of GRAMMER, WORD, SPACING, STANDARD, TYPO, FOREIGN_WORD, CONFUSABLE_WORDS, SENTENCE, CONFIRM

Rules:
- Only report actual spelling, spacing, or grammar errors in Korean prose.
- Do NOT modify markdown syntax, URLs, file paths, tags, or YAML.
- Do NOT suggest stylistic changes.
- Return [] if no errors.

Text:
"""
`;

export async function checkSpellingWithGemini(
	text: string,
	apiKey: string,
	model = "gemini-3.6-flash"
): Promise<SpellCheckResult> {
	const chunks = splitIntoChunks(text);
	const allRaw: GeminiRawCorrection[] = [];
	const seen = new Set<string>();

	for (const chunk of chunks) {
		const raw = await callGemini(chunk.text, apiKey, model);
		for (const item of raw) {
			const key = `${item.original}|${item.revised}`;
			if (seen.has(key)) continue;
			seen.add(key);
			allRaw.push(item);
		}
	}

	const corrections = attachOffsets(
		text,
		allRaw.map((item) => ({
			...item,
			category: VALID_CATEGORIES.has(item.category)
				? item.category
				: "CONFIRM",
		}))
	);

	let revisedText = text;
	for (let i = corrections.length - 1; i >= 0; i--) {
		const c = corrections[i];
		revisedText =
			revisedText.slice(0, c.beginOffset) +
			c.revised +
			revisedText.slice(c.beginOffset + c.length);
	}

	return { corrections, revisedText };
}

async function callGemini(
	text: string,
	apiKey: string,
	model: string
): Promise<GeminiRawCorrection[]> {
	const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

	const response = await requestUrl({
		url,
		method: "POST",
		body: JSON.stringify({
			contents: [
				{
					parts: [{ text: PROMPT + text + '\n"""' }],
				},
			],
			generationConfig: {
				temperature: 0.1,
				responseMimeType: "application/json",
			},
		}),
		contentType: "application/json",
		headers: { "x-goog-api-key": apiKey },
		throw: false,
	});

	if (response.status < 200 || response.status >= 300) {
		if (response.status === 401 || response.status === 403) {
			throw new Error(
				"Gemini API 키가 유효하지 않습니다. 설정에서 확인해주세요."
			);
		}
		if (response.status === 404) {
			throw new Error(
				"선택한 Gemini 모델을 사용할 수 없습니다. 설정에서 다른 모델을 선택해주세요."
			);
		}
		throw new Error(`맞춤법 검사 실패 (${response.status})`);
	}

	const parsed: unknown = JSON.parse(response.text);
	if (!parsed || typeof parsed !== "object") return [];

	const candidates = (parsed as Record<string, unknown>).candidates;
	if (!Array.isArray(candidates) || candidates.length === 0) return [];

	const first: unknown = candidates.at(0);
	if (!first || typeof first !== "object") return [];

	const content = (first as Record<string, unknown>).content;
	if (!content || typeof content !== "object") return [];

	const parts = (content as Record<string, unknown>).parts;
	if (!Array.isArray(parts) || parts.length === 0) return [];

	const part: unknown = parts.at(0);
	if (!part || typeof part !== "object") return [];

	const rawText = (part as Record<string, unknown>).text;
	if (typeof rawText !== "string" || !rawText) return [];

	return parseGeminiJson(rawText);
}

function isGeminiRawCorrection(value: unknown): value is GeminiRawCorrection {
	if (!value || typeof value !== "object") return false;
	const item = value as Record<string, unknown>;
	return (
		typeof item.original === "string" &&
		typeof item.revised === "string" &&
		item.original !== item.revised
	);
}

function parseGeminiJson(rawText: string): GeminiRawCorrection[] {
	try {
		const parsed: unknown = JSON.parse(rawText.trim());
		let items: unknown[] = [];
		if (Array.isArray(parsed)) {
			items = parsed;
		} else if (parsed && typeof parsed === "object") {
			const corrections = (parsed as Record<string, unknown>).corrections;
			if (Array.isArray(corrections)) items = corrections;
		}

		return items.filter(isGeminiRawCorrection).map((item) => ({
			original: item.original,
			revised: item.revised,
			comment:
				typeof item.comment === "string" ? item.comment : "맞춤법 교정",
			category:
				typeof item.category === "string" ? item.category : "CONFIRM",
		}));
	} catch {
		const match = rawText.match(/\[[\s\S]*\]/);
		if (!match) return [];
		try {
			return parseGeminiJson(match[0]);
		} catch {
			return [];
		}
	}
}

function splitIntoChunks(text: string): Array<{ text: string; offset: number }> {
	if (text.length <= CHUNK_SIZE) {
		return [{ text, offset: 0 }];
	}

	const chunks: Array<{ text: string; offset: number }> = [];
	let start = 0;

	while (start < text.length) {
		let end = Math.min(start + CHUNK_SIZE, text.length);
		if (end < text.length) {
			const slice = text.slice(start, end);
			const lastBreak = Math.max(
				slice.lastIndexOf("\n\n"),
				slice.lastIndexOf("\n")
			);
			if (lastBreak > CHUNK_SIZE * 0.5) {
				end = start + lastBreak + 1;
			}
		}
		chunks.push({ text: text.slice(start, end), offset: start });
		start = end;
	}

	return chunks;
}
