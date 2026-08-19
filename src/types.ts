export interface SpellCorrection {
	original: string;
	revised: string;
	comment: string;
	category: string;
	ruleArticle?: string;
	beginOffset: number;
	length: number;
}

export interface SpellCheckResult {
	corrections: SpellCorrection[];
	revisedText: string;
}

export type SpellEngine = "bareun" | "gemini";
