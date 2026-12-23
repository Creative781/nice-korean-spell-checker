import { requestUrl } from "obsidian";
import { SpellCheckResult, SpellCorrection } from "./types";
import { attachOffsets } from "./text-utils";

interface GeminiRawCorrection {
	original: string;
	revised: string;
	comment: string;
	category: string;
}

const CHUNK_SIZE = 4000;
const UNREADABLE_RESPONSE = "Gemini 응답을 해석할 수 없습니다. 다시 시도해주세요.";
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
	const corrections: SpellCorrection[] = [];

	// 같은 오류가 여러 번 나올 수 있으므로 조각마다 따로 위치를 찾는다.
	for (const chunk of chunks) {
		if (!chunk.text.trim()) continue;
		const raw = await callGemini(chunk.text, apiKey, model);
		const located = attachOffsets(
			chunk.text,
			raw.map((item) => ({
				...item,
				category: VALID_CATEGORIES.has(item.category)
					? item.category
					: "CONFIRM",
			}))
		);
		for (const c of located) {
			corrections.push({ ...c, beginOffset: c.beginOffset + chunk.offset });
		}
	}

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
		if (
			response.status === 401 ||
			response.status === 403 ||
			(response.status === 400 && response.text.includes("API_KEY_INVALID"))
		) {
			throw new Error(
				"Gemini API 키가 유효하지 않습니다. 설정에서 확인해주세요."
			);
		}
		if (response.status === 404) {
			throw new Error(
				"선택한 Gemini 모델을 사용할 수 없습니다. 설정에서 다른 모델을 선택해주세요."
			);
		}
		if (response.status === 429) {
			throw new Error(
				"Gemini 사용 한도를 초과했습니다. 잠시 후 다시 시도해주세요."
			);
		}
		throw new Error(`맞춤법 검사 실패 (${response.status})`);
	}

	return parseGeminiJson(extractResponseText(response.text));
}

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object"
		? (value as Record<string, unknown>)
		: {};
}

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? (value as unknown[]) : [];
}

/** 응답이 비었거나 잘렸으면 "오류 없음"으로 오해하지 않도록 예외를 던진다. */
function extractResponseText(body: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		throw new Error(UNREADABLE_RESPONSE);
	}

	const candidate = asRecord(asArray(asRecord(parsed).candidates)[0]);
	if (candidate.finishReason === "MAX_TOKENS") {
		throw new Error(
			"Gemini 응답이 너무 길어 중간에 잘렸습니다. 일부만 선택해 검사해주세요."
		);
	}

	const text = asArray(asRecord(candidate.content).parts)
		.map(asRecord)
		.filter((part) => part.thought !== true)
		.map((part) => (typeof part.text === "string" ? part.text : ""))
		.join("");
	if (!text.trim()) {
		throw new Error("Gemini가 검사 결과를 반환하지 않았습니다. 다시 시도해주세요.");
	}
	return text;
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
	const parsed = parseJsonLoosely(rawText);
	const items = Array.isArray(parsed)
		? (parsed as unknown[])
		: asRecord(parsed).corrections;
	if (!Array.isArray(items)) throw new Error(UNREADABLE_RESPONSE);

	return (items as unknown[]).filter(isGeminiRawCorrection).map((item) => ({
		original: item.original,
		revised: item.revised,
		comment:
			typeof item.comment === "string" ? item.comment : "맞춤법 교정",
		category:
			typeof item.category === "string" ? item.category : "CONFIRM",
	}));
}

/** 코드 블록 등으로 감싼 응답이면 안쪽 배열만 다시 해석한다. */
function parseJsonLoosely(rawText: string): unknown {
	try {
		return JSON.parse(rawText);
	} catch {
		const match = rawText.match(/\[[\s\S]*\]/);
		if (!match) return null;
		try {
			return JSON.parse(match[0]);
		} catch {
			return null;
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
