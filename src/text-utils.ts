import { SpellCorrection } from "./types";

export function stripFrontmatter(text: string): {
	body: string;
	bodyOffset: number;
} {
	const match = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
	if (!match) {
		return { body: text, bodyOffset: 0 };
	}
	const bodyOffset = match[0].length;
	return { body: text.slice(bodyOffset), bodyOffset };
}

/** 사용자의 현지 시간 기준 YYYY-MM-DD. */
export function formatLocalDate(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 표가 깨지지 않도록 셀 안의 줄바꿈과 | 를 처리한다. */
export function escapeTableCell(text: string): string {
	return text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}

export function attachOffsets(
	text: string,
	items: Array<{
		original: string;
		revised: string;
		comment: string;
		category: string;
		ruleArticle?: string;
	}>
): SpellCorrection[] {
	const sorted = [...items].sort((a, b) => {
		const ia = text.indexOf(a.original);
		const ib = text.indexOf(b.original);
		return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
	});

	const usedRanges: Array<{ start: number; end: number }> = [];
	const results: SpellCorrection[] = [];
	let searchFrom = 0;

	for (const item of sorted) {
		if (!item.original || item.original === item.revised) continue;

		let idx = text.indexOf(item.original, searchFrom);
		while (idx !== -1) {
			const end = idx + item.original.length;
			const overlaps = usedRanges.some(
				(u) => idx < u.end && end > u.start
			);
			if (!overlaps) break;
			idx = text.indexOf(item.original, idx + 1);
		}

		if (idx === -1) {
			idx = text.indexOf(item.original);
			while (idx !== -1) {
				const end = idx + item.original.length;
				const overlaps = usedRanges.some(
					(u) => idx < u.end && end > u.start
				);
				if (!overlaps) break;
				idx = text.indexOf(item.original, idx + 1);
			}
		}

		if (idx === -1) continue;

		const end = idx + item.original.length;
		usedRanges.push({ start: idx, end });
		searchFrom = end;

		results.push({
			...item,
			beginOffset: idx,
			length: item.original.length,
		});
	}

	return results.sort((a, b) => a.beginOffset - b.beginOffset);
}
