/* ────────────────────────────────────────────────────────────────────────────
   Resources: a hand-picked directory of the best free, reputable places to learn,
   build, look things up and get things done, across every domain the OS serves.

   Inclusion rule: free to use (at least the core), run by a known institution or
   a long-lived open project, and an address that has been stable for years. No
   affiliate links, nothing that sells advice. Health and money entries are
   official reference sources, not advice.

   PURE: the catalogue and its search.
   ──────────────────────────────────────────────────────────────────────────── */

export type ResourceDomain =
  | "learn" | "code" | "ai" | "linux" | "design" | "science" | "data" | "writing"
  | "health" | "money" | "security" | "media" | "maps" | "productivity" | "civic" | "kids";

export interface Resource {
  id: string;
  name: string;
  url: string;
  domain: ResourceDomain;
  blurb: string;
  tags: string[];
}

export const DOMAINS: Array<{ id: ResourceDomain; name: string; icon: string }> = [
  { id: "learn", name: "Learn", icon: "atlas" },
  { id: "code", name: "Code", icon: "ide" },
  { id: "ai", name: "AI", icon: "spark" },
  { id: "linux", name: "Linux & terminal", icon: "linux" },
  { id: "design", name: "Design", icon: "brush" },
  { id: "science", name: "Science", icon: "observatory" },
  { id: "data", name: "Data", icon: "signals" },
  { id: "writing", name: "Writing", icon: "notes" },
  { id: "health", name: "Health (reference)", icon: "shield" },
  { id: "money", name: "Money (reference)", icon: "calc" },
  { id: "security", name: "Security", icon: "key" },
  { id: "media", name: "Free media", icon: "media" },
  { id: "maps", name: "Maps & places", icon: "home" },
  { id: "productivity", name: "Make & organise", icon: "tasks" },
  { id: "civic", name: "Civic & law", icon: "report" },
  { id: "kids", name: "Kids", icon: "sparkles" },
];

const r = (id: string, name: string, url: string, domain: ResourceDomain, blurb: string, tags: string[] = []): Resource => ({ id, name, url, domain, blurb, tags });

export const RESOURCES: Resource[] = [
  // Learn
  r("khan", "Khan Academy", "https://www.khanacademy.org/", "learn", "Free courses from arithmetic to calculus, science and economics.", ["math", "course", "school"]),
  r("mitocw", "MIT OpenCourseWare", "https://ocw.mit.edu/", "learn", "Materials from thousands of real MIT courses, free.", ["university", "lectures"]),
  r("openstax", "OpenStax", "https://openstax.org/", "learn", "Peer-reviewed, openly licensed textbooks.", ["textbook", "university"]),
  r("fcc", "freeCodeCamp", "https://www.freecodecamp.org/", "learn", "Learn to code with free certifications and projects.", ["code", "course"]),
  r("wikipedia", "Wikipedia", "https://www.wikipedia.org/", "learn", "The free encyclopedia, in hundreds of languages.", ["reference", "encyclopedia"]),
  r("gutenberg", "Project Gutenberg", "https://www.gutenberg.org/", "learn", "Over 70,000 free public-domain ebooks.", ["books", "literature"]),
  r("archive", "Internet Archive", "https://archive.org/", "learn", "Books, film, software and the Wayback Machine.", ["library", "history", "wayback"]),
  r("wikibooks", "Wikibooks", "https://www.wikibooks.org/", "learn", "Open textbooks written by volunteers.", ["textbook"]),

  // Code
  r("mdn", "MDN Web Docs", "https://developer.mozilla.org/", "code", "The reference for HTML, CSS and JavaScript.", ["web", "javascript", "css"]),
  r("devdocs", "DevDocs", "https://devdocs.io/", "code", "Hundreds of API docs in one fast, searchable place.", ["reference", "api"]),
  r("github", "GitHub", "https://github.com/", "code", "Where most open-source code lives.", ["git", "open source"]),
  r("stackoverflow", "Stack Overflow", "https://stackoverflow.com/", "code", "Questions and answers for programmers.", ["q&a", "debugging"]),
  r("pydocs", "Python documentation", "https://docs.python.org/3/", "code", "The official Python docs and tutorial.", ["python"]),
  r("rustbook", "The Rust Book", "https://doc.rust-lang.org/book/", "code", "The official guide to Rust.", ["rust"]),
  r("tshandbook", "TypeScript Handbook", "https://www.typescriptlang.org/docs/", "code", "The official TypeScript documentation.", ["typescript", "javascript"]),
  r("caniuse", "Can I use", "https://caniuse.com/", "code", "Which browsers support which web features.", ["web", "compatibility"]),
  r("regex101", "regex101", "https://regex101.com/", "code", "Build and explain regular expressions.", ["regex", "tool"]),
  r("nodejs", "Node.js docs", "https://nodejs.org/docs/latest/api/", "code", "The Node.js API reference.", ["javascript", "node"]),

  // AI
  r("hf", "Hugging Face", "https://huggingface.co/", "ai", "Open models, datasets and demos.", ["models", "datasets", "open source"]),
  r("arxiv-cs", "arXiv: AI", "https://arxiv.org/list/cs.AI/recent", "ai", "The newest AI research papers, free.", ["papers", "research"]),
  r("anthropic-docs", "Claude docs", "https://docs.claude.com/", "ai", "Anthropic's documentation for Claude and Claude Code.", ["claude", "api", "agents"]),
  r("openai-docs", "OpenAI docs", "https://platform.openai.com/docs", "ai", "OpenAI's API documentation.", ["api", "gpt"]),
  r("ollama-lib", "Ollama library", "https://ollama.com/library", "ai", "Open models you can run locally with Ollama.", ["local", "models"]),
  r("openrouter", "OpenRouter models", "https://openrouter.ai/models", "ai", "Hundreds of models behind one API, with prices.", ["models", "pricing"]),
  r("mcp-spec", "Model Context Protocol", "https://modelcontextprotocol.io/", "ai", "The open protocol for giving models tools.", ["mcp", "tools", "agents"]),

  // Linux & terminal
  r("alpine-pkgs", "Alpine packages", "https://pkgs.alpinelinux.org/packages", "linux", "Search what `apk add` can install in Linux here.", ["apk", "packages"]),
  r("explainshell", "explainshell", "https://explainshell.com/", "linux", "Paste a command line, see what each part does.", ["shell", "commands"]),
  r("tldr", "tldr pages", "https://tldr.sh/", "linux", "Short, practical examples for command-line tools.", ["commands", "cheatsheet"]),
  r("man7", "Linux man pages", "https://man7.org/linux/man-pages/", "linux", "The Linux manual, online.", ["man", "reference"]),
  r("unkernel", "unkernel", "https://github.com/pithings/unkernel", "linux", "The Linux-in-WebAssembly that runs Linux in this OS.", ["wasm", "kernel"]),
  r("linuxjourney", "Linux Journey", "https://linuxjourney.com/", "linux", "Learn Linux from the ground up.", ["learn", "beginner"]),

  // Design
  r("gfonts", "Google Fonts", "https://fonts.google.com/", "design", "Free, open-source fonts.", ["fonts", "type"]),
  r("unsplash", "Unsplash", "https://unsplash.com/", "design", "Free high-resolution photos.", ["photos", "images"]),
  r("coolors", "Coolors", "https://coolors.co/", "design", "Generate and explore colour palettes.", ["color", "palette"]),
  r("lucide", "Lucide icons", "https://lucide.dev/", "design", "Clean, open-source icons.", ["icons", "svg"]),
  r("material-symbols", "Material Symbols", "https://fonts.google.com/icons", "design", "Google's open icon set.", ["icons"]),
  r("excalidraw", "Excalidraw", "https://excalidraw.com/", "design", "Hand-drawn style diagrams and whiteboards.", ["diagram", "whiteboard"]),

  // Science
  r("nasa", "NASA", "https://www.nasa.gov/", "science", "Missions, images and science from NASA.", ["space", "astronomy"]),
  r("nasa-apis", "NASA Open APIs", "https://api.nasa.gov/", "science", "Free APIs: astronomy pictures, Mars rovers, asteroids.", ["api", "space"]),
  r("pubmed", "PubMed", "https://pubmed.ncbi.nlm.nih.gov/", "science", "Search 37 million biomedical papers.", ["biology", "medicine", "papers"]),
  r("wolfram", "Wolfram|Alpha", "https://www.wolframalpha.com/", "science", "Computes answers to math and science questions.", ["math", "compute"]),
  r("oeis", "OEIS", "https://oeis.org/", "science", "The encyclopedia of integer sequences.", ["math", "sequences"]),
  r("arxiv", "arXiv", "https://arxiv.org/", "science", "Open-access preprints in physics, math, CS and more.", ["papers", "research"]),

  // Data
  r("owid", "Our World in Data", "https://ourworldindata.org/", "data", "Research and charts on the world's biggest problems.", ["charts", "statistics"]),
  r("datagov", "Data.gov", "https://data.gov/", "data", "Open data from the US government.", ["government", "datasets"]),
  r("worldbank", "World Bank Open Data", "https://data.worldbank.org/", "data", "Development indicators for every country.", ["economics", "datasets"]),
  r("kaggle", "Kaggle datasets", "https://www.kaggle.com/datasets", "data", "Community datasets and notebooks.", ["datasets", "ml"]),
  r("fred", "FRED", "https://fred.stlouisfed.org/", "data", "800,000 economic time series from the St. Louis Fed.", ["economics", "time series"]),

  // Writing
  r("owl", "Purdue OWL", "https://owl.purdue.edu/", "writing", "Writing, grammar and citation guides.", ["grammar", "citation"]),
  r("wiktionary", "Wiktionary", "https://www.wiktionary.org/", "writing", "The free dictionary, with etymology.", ["dictionary"]),
  r("plainlanguage", "Plain language guidelines", "https://www.plainlanguage.gov/guidelines/", "writing", "How to write so people understand the first time.", ["style", "clarity"]),

  // Health (official reference, not advice)
  r("medlineplus", "MedlinePlus", "https://medlineplus.gov/", "health", "Plain-language health information from the US National Library of Medicine.", ["reference", "medicine"]),
  r("who", "World Health Organization", "https://www.who.int/", "health", "Global health facts and guidance.", ["global", "public health"]),
  r("cdc", "CDC", "https://www.cdc.gov/", "health", "US public health information.", ["public health"]),

  // Money (official reference, not advice)
  r("investorgov", "Investor.gov", "https://www.investor.gov/", "money", "The SEC's site for learning how investing works and spotting fraud.", ["investing", "education"]),
  r("cfpb", "Consumer Financial Protection Bureau", "https://www.consumerfinance.gov/", "money", "Plain guides to credit, loans and complaints.", ["credit", "consumer"]),

  // Security
  r("owasp", "OWASP", "https://owasp.org/", "security", "The reference for web application security.", ["web", "appsec"]),
  r("hibp", "Have I Been Pwned", "https://haveibeenpwned.com/", "security", "Check whether an email appeared in a data breach.", ["breach", "passwords"]),
  r("cisa", "CISA", "https://www.cisa.gov/", "security", "US cybersecurity guidance and known exploited vulnerabilities.", ["advisories"]),
  r("ssd", "Surveillance Self-Defense", "https://ssd.eff.org/", "security", "The EFF's guide to protecting yourself online.", ["privacy"]),

  // Free media
  r("freesound", "Freesound", "https://freesound.org/", "media", "Creative Commons sound effects and samples.", ["audio", "sfx"]),
  r("musopen", "Musopen", "https://musopen.org/", "media", "Free classical recordings and sheet music.", ["music", "classical"]),
  r("fma", "Free Music Archive", "https://freemusicarchive.org/", "media", "Free, legal music downloads.", ["music"]),
  r("commons", "Wikimedia Commons", "https://commons.wikimedia.org/", "media", "100 million freely usable images and media.", ["images", "video"]),
  r("polyhaven", "Poly Haven", "https://polyhaven.com/", "media", "CC0 HDRIs, textures and 3D models.", ["3d", "textures", "cc0"]),

  // Maps & places
  r("osm", "OpenStreetMap", "https://www.openstreetmap.org/", "maps", "The free, editable map of the world.", ["maps", "open data"]),
  r("windy", "Windy", "https://www.windy.com/", "maps", "Live weather forecasts on a map.", ["weather"]),
  r("timeanddate", "timeanddate.com", "https://www.timeanddate.com/", "maps", "Time zones, calendars and sun and moon times.", ["time", "calendar"]),

  // Make & organise
  r("tldraw", "tldraw", "https://www.tldraw.com/", "productivity", "A fast, free infinite canvas.", ["whiteboard", "sketch"]),
  r("diagrams", "draw.io", "https://app.diagrams.net/", "productivity", "Free flowcharts and diagrams.", ["diagram"]),
  r("photopea", "Photopea", "https://www.photopea.com/", "productivity", "A free photo editor in the browser.", ["photos", "editor"]),
  r("squoosh", "Squoosh", "https://squoosh.app/", "productivity", "Shrink images without losing quality.", ["images", "compress"]),

  // Civic & law
  r("usagov", "USA.gov", "https://www.usa.gov/", "civic", "Find US government services and information.", ["government"]),
  r("lii", "Cornell LII", "https://www.law.cornell.edu/", "civic", "Free access to US law and legal explanations.", ["law", "reference"]),
  r("congress", "Congress.gov", "https://www.congress.gov/", "civic", "US legislation and the Congressional Record.", ["law", "government"]),

  // Kids
  r("scratch", "Scratch", "https://scratch.mit.edu/", "kids", "Make games and stories with block coding.", ["code", "games"]),
  r("pbskids", "PBS Kids", "https://pbskids.org/", "kids", "Free educational games and videos.", ["games", "video"]),
  r("code-org", "Code.org", "https://code.org/", "kids", "Coding lessons and Hour of Code.", ["code", "school"]),
];

/** Case-insensitive search over name, blurb, tags and domain; every word must match. */
export function searchResources(query: string, domain: ResourceDomain | "all" = "all", list: Resource[] = RESOURCES): Resource[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((x) => {
    if (domain !== "all" && x.domain !== domain) return false;
    if (!words.length) return true;
    const hay = `${x.name} ${x.blurb} ${x.tags.join(" ")} ${x.domain} ${new URL(x.url).hostname}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
