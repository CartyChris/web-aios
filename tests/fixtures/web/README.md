# Web fixtures

Trimmed copies of real responses, captured on 2026-12-21 from a home connection with the same
request the server route makes. Each file is under 40 KB. tests/webread.test.mjs reads them.
Nothing here is invented; things that were cut are noted below.

| File | What it is | What was cut |
| --- | --- | --- |
| bing-shop.html | Bing, query "best small local llm 2026": ten shop and dictionary pages (Best Buy, Merriam-Webster) that share only the word "best" with the query | styles, scripts, page chrome |
| bing-sourdough.html | Bing, query "sourdough starter recipe": ten on-topic results | styles, scripts, page chrome |
| ddg-lite.html | lite.duckduckgo.com/lite, same query as bing-shop: ten on-topic results | page chrome |
| ddg-challenge.html | What DuckDuckGo returns (HTTP 202) when it takes the request for a bot: no results | none |
| wikipedia-search.json | api.php?action=query&list=search, five hits | none |
| se-question.json, se-answers.json | api.stackexchange.com/2.3, question 11227809 with filter=withbody, and its top three answers | answer bodies cut to 3500 characters |
| npm-react-latest.json, npm-leftpad-latest.json | registry.npmjs.org/<name>/latest (no README in this form) | none |
| npm-readme.md | cdn.jsdelivr.net/npm/left-pad@1.3.0/README.md | none |
| youtube-watch.html | The ytInitialPlayerResponse a watch page embeds, for jNQXAC9IVRw ("Me at the zoo", 19 s) | everything else on the page; caption addresses shortened to ?v=<id>&lang=<code> |
| youtube-player.json | The Innertube ANDROID player answer for the same video | streaming formats |
| timedtext-srv3.xml, timedtext-classic.xml, timedtext-json3.json | The three caption formats for the same video | none |
| youtube-results.html | The ytInitialData of a results page, three videoRenderers | the rest of the page |

Personal parameters (consent and session cookies, visitor data, client IPs) were removed from every file.
When a site changes what it sends, capture a new copy the same way and update the numbers the tests pin.
