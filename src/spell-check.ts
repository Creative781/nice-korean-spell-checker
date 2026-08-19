import { SpellEngine, SpellCheckResult } from "./types";
import { checkSpellingWithBareun } from "./bareun-api";
import { checkSpellingWithGemini } from "./gemini-api";

export async function checkSpelling(
	text: string,
	engine: SpellEngine,
	apiKey: string,
	geminiModel?: string
): Promise<SpellCheckResult> {
	if (engine === "gemini") {
		return checkSpellingWithGemini(text, apiKey, geminiModel);
	}
	return checkSpellingWithBareun(text, apiKey);
}
