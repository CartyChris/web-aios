/* A five-letter word game. PURE. The word list was written for this game. */

export const WORDS = `
about above actor acute admit adopt adult after again agent agree ahead alarm album alert alike alive allow
alone along alter among anger angle ankle apple apply arena argue arise armor array arrow aside asset audio
avoid awake award aware bacon badge baker basic basin batch beach beard beast begin being below bench berry
birth black blade blame blank blast blaze bleed blend bless blind block bloom board boast bonus boost booth
bound brain brake brand brass brave bread break brick bride brief bring broad broke brook broom brown brush
build built bunch burst cabin cable camel canal candy canoe cargo carry carve catch cause cedar chain chair
chalk charm chart chase cheap check cheek cheer chess chest chief child chill china choir chord civic claim
clash class clean clear clerk click cliff climb cling cloak clock close cloth cloud clown coach coast cocoa
color comet coral couch count court cover crack craft crane crash crawl cream creek crest crisp cross crowd
crown crumb crush crust curve cycle daily dairy daisy dance decay delay delta dense depth diary digit diner
dirty ditch diver dodge donor doubt dough dozen draft drain drama dream dress drift drill drink drive eager
eagle early earth easel eight elbow elder elect empty enjoy enter entry equal error essay event every exact
exist extra fable faint fairy faith false fancy feast fence ferry fever fiber field fifth fifty fight final
first flame flash fleet flesh float flock flood floor flour fluid flute focus force forge forth forty found
frame fresh front frost fruit funny giant given glass gleam globe glory glove grace grade grain grand grant
grape graph grasp grass great green greet grief grill grind group grove growl guard guess guest guide habit
happy harsh haste haunt haven heart heavy hedge hello hobby honey honor horse hotel house human humor hurry
ideal image index inner input irony ivory jelly jewel joint judge juice knife knock known label labor large
laser later laugh layer learn lemon level light limit linen liver local lodge logic loose lucky lunar lunch
magic major maple march match maybe mayor medal melon mercy merit merry metal meter minor model money month
moral motor mount mouse mouth movie music nerve never night noble noise north novel nurse ocean offer often
olive onion opera orbit order organ other otter outer owner paint panel panic paper party pasta patch pause
peace peach pearl pedal penny phase phone photo piano piece pilot pitch pixel pizza place plain plane plant
plate plaza point polar porch pound power press price pride prime print prize proof proud pulse punch pupil
puppy quack quart queen quest quick quiet quilt quite quota radar radio raise ranch range rapid raven reach
react ready realm rebel reply rider ridge rifle right rigid river roast robin robot rocky rough round route
royal rugby ruler rural salad sauce scale scarf scene scent scoop scope score scout scrap seven shade shake
shape share shark sharp sheep sheet shelf shell shift shine shirt shock shore short shout shown sight silly
since sixth skate skill skirt slate sleep slice slide slope small smart smell smile smoke snack snake solar
solid solve sound south space spare spark speak speed spell spend spice spike spine spoke spoon sport squad
stack staff stage stair stamp stand start state steam steel steep stick stiff still stone stool store storm
story stove straw strip study stuff style sugar sunny super swamp swarm sweet swift swing sword table taste
teach thank theme thick thing think third thorn three throw thumb tiger tight title toast today token tooth
topic torch total touch tough tower toxic trace track trade trail train treat trend trial tribe trick truck
truly trunk trust truth tulip twice twist uncle under union unite unity until upper urban usage usual valid
value vapor vault video visit vital vivid vocal voice wagon waist waste watch water weary weave whale wheat
wheel where which while whirl white whole width witch woman world worry worth wound wrist write wrong yacht
yield young youth zebra
`.trim().split(/\s+/);

export const TRIES = 6;
/** 2 right place, 1 elsewhere in the word, 0 not in it (or not that many times). */
export function mark(guess: string, answer: string): number[] {
  const out = [0, 0, 0, 0, 0], left: Record<string, number> = {};
  for (let i = 0; i < 5; i++) if (guess[i] === answer[i]) out[i] = 2; else left[answer[i]] = (left[answer[i]] ?? 0) + 1;
  // Exact hits are counted first, so a repeated letter is never credited twice.
  for (let i = 0; i < 5; i++) if (!out[i] && left[guess[i]]) { out[i] = 1; left[guess[i]]--; }
  return out;
}
/** What each letter is known to be, the best news winning. */
export function keyboard(guesses: readonly string[], answer: string): Record<string, number> {
  const k: Record<string, number> = {};
  for (const g of guesses) mark(g, answer).forEach((m, i) => { k[g[i]] = Math.max(k[g[i]] ?? 0, m); });
  return k;
}
/** Everyone gets the same word on the same day; a stride coprime to the list visits every word. */
export const wordOfDay = (day: number) => WORDS[(((day * 271) % WORDS.length) + WORDS.length) % WORDS.length];
export const dayNumber = (y: number, month: number, d: number) => Math.round(Date.UTC(y, month, d) / 86_400_000);
