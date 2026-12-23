import { requestUrl } from "obsidian";
import { SpellCorrection, SpellCheckResult } from "./types";

interface TextSpan {
	content: string;
	/** 값이 0이면 응답에서 생략될 수 있다. */
	beginOffset?: number;
	length?: number;
}

interface Revision {
	revised: string;
	score?: number;
	category?: string;
	helpId?: string;
}

interface RevisedBlock {
	origin: TextSpan;
	revised: string;
	revisions?: Revision[];
	nested?: RevisedBlock[];
}

interface ReviseHelp {
	id: string;
	category?: string;
	comment?: string;
	examples?: string[];
	ruleArticle?: string;
}

interface BareunApiResponse {
	origin: string;
	revised: string;
	revisedBlocks?: RevisedBlock[];
	revisedSentences?: { origin: string; revised: string }[];
	helps?: Record<string, ReviseHelp>;
}

const CATEGORY_LABEL: Record<string, string> = {
	GRAMMER: "맞춤법/어법 오류",
	WORD: "단어 규칙 오류",
	SPACING: "띄어쓰기 오류",
	STANDARD: "표준어 오류",
	TYPO: "오탈자",
	FOREIGN_WORD: "외래어 표기 오류",
	CONFUSABLE_WORDS: "혼동어 오류",
	SENTENCE: "문장 오류",
	CONFIRM: "확인 필요",
};

export function categoryToKorean(cat: string): string {
	return CATEGORY_LABEL[cat] || "맞춤법 교정";
}

export async function checkSpellingWithBareun(
	text: string,
	apiKey: string
): Promise<SpellCheckResult> {
	const url =
		"https://api.bareun.ai/bareun.RevisionService/CorrectError";

	const response = await requestUrl({
		url,
		method: "POST",
		body: JSON.stringify({
			document: { content: text, language: "ko_KR" },
			encoding_type: "UTF8",
		}),
		contentType: "application/json",
		headers: { "api-key": apiKey },
		throw: false,
	});

	if (response.status < 200 || response.status >= 300) {
		if (response.status === 401 || response.status === 403) {
			throw new Error(
				"API 키가 유효하지 않습니다. 설정에서 확인해주세요."
			);
		}
		if (response.status === 429) {
			throw new Error("API 사용 한도를 초과했습니다. 잠시 후 다시 시도해주세요.");
		}
		throw new Error(`맞춤법 검사 실패 (${response.status})`);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(response.text);
	} catch {
		parsed = null;
	}
	if (!parsed || typeof parsed !== "object") {
		throw new Error("맞춤법 검사 응답을 해석할 수 없습니다.");
	}
	return parseResponse(parsed as BareunApiResponse, text);
}

function parseResponse(
	data: BareunApiResponse,
	originalText: string
): SpellCheckResult {
	const corrections: SpellCorrection[] = [];
	const helps = data.helps || {};

	if (data.revisedBlocks) {
		for (const block of data.revisedBlocks) {
			extractCorrections(block, originalText, helps, corrections);
		}
	}

	corrections.sort((a, b) => a.beginOffset - b.beginOffset);

	const seen = new Set<number>();
	const unique = corrections.filter((c) => {
		if (seen.has(c.beginOffset)) return false;
		seen.add(c.beginOffset);
		return true;
	});

	return {
		corrections: unique,
		revisedText: data.revised || originalText,
	};
}

function extractCorrections(
	block: RevisedBlock,
	originalText: string,
	helps: Record<string, ReviseHelp>,
	out: SpellCorrection[]
): void {
	if (!block.origin?.content || !block.revised) return;
	if (block.origin.content === block.revised) return;
	if (!block.origin.content.trim()) return;

	const catStr = block.revisions?.[0]?.category || "";
	const helpId = block.revisions?.[0]?.helpId;
	const help = helpId ? helps[helpId] : undefined;

	let comment = help?.comment || categoryToKorean(catStr) || "맞춤법 교정";
	if (help?.examples?.length) {
		comment += "\n예: " + help.examples.slice(0, 3).join(", ");
	}
	const ruleArticle = help?.ruleArticle;

	const byteOffset = block.origin.beginOffset ?? 0;
	const charOffset = utf8OffsetToCharOffset(originalText, byteOffset);

	if (charOffset < 0 || charOffset >= originalText.length) return;

	out.push({
		original: block.origin.content,
		revised: block.revised,
		comment,
		category: catStr,
		ruleArticle,
		beginOffset: charOffset,
		length: block.origin.content.length,
	});
}

function utf8OffsetToCharOffset(text: string, byteOffset: number): number {
	let bytes = 0;
	for (let i = 0; i < text.length; i++) {
		if (bytes >= byteOffset) return i;
		const code = text.codePointAt(i)!;
		if (code <= 0x7f) bytes += 1;
		else if (code <= 0x7ff) bytes += 2;
		else if (code <= 0xffff) bytes += 3;
		else {
			bytes += 4;
			i++;
		}
	}
	if (bytes === byteOffset) return text.length;
	return -1;
}
