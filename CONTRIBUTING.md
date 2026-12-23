# Contributing

Bug reports, suggestions, and pull requests are welcome, in Korean or English.
버그 제보, 제안, PR 모두 환영합니다. 한국어로 쓰셔도 됩니다.

## Reporting issues / 버그 제보

Open an [issue](https://github.com/Creative781/nice-korean-spell-checker/issues) with:

- Obsidian version, plugin version, and platform (desktop / mobile)
- The engine you use (Bareun or Gemini, and the Gemini model)
- A short sample sentence and the steps to reproduce the problem

**Never include your API key.** API 키는 절대 올리지 마세요.

## Development / 개발

```bash
npm install
npm run dev                        # watch build
npm run build                      # production build → main.js
npx tsc -noEmit -skipLibCheck      # type check
```

Copy `main.js`, `manifest.json`, and `styles.css` to
`<vault>/.obsidian/plugins/nice-korean-spell-checker/` in a test vault, then reload Obsidian.

## Pull requests

- Keep each pull request to one change, and describe how you tested it.
- The plugin also runs on mobile, so do not use Node.js or Electron APIs.
- Commit the rebuilt `main.js` together with source changes.
- Version bumps and releases are handled by the maintainer.
