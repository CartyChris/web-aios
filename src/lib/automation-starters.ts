/* Six automations to start from. PURE. */

import { EMPTY_DRAFT, type Draft } from "./automations";

export const STARTERS: ReadonlyArray<{ id: string; icon: string; about: string; draft: Draft }> = [
  {
    id: "morning-plan", icon: "sparkles", about: "Looks at your calendar and tasks and writes a plan for the day.",
    draft: { ...EMPTY_DRAFT, name: "Morning plan", prompt: "Look at my calendar and my tasks for today and write me a plan for the day. Put the most important thing first, be realistic about time, and say what could wait." },
  },
  {
    id: "day-review", icon: "report", about: "Sums up what happened today and what is still open.",
    draft: { ...EMPTY_DRAFT, name: "End-of-day review", when: { on: "days", days: [1, 2, 3, 4, 5], time: "17:30" }, prompt: "Look at what happened on this device today, my calendar and my tasks. Write a short review: what got done, what is still open, and the first thing for tomorrow." },
  },
  {
    id: "notes-tidy", icon: "notes", about: "Reads your notes once a week and suggests what to merge, rename or finish. It changes nothing.",
    draft: { ...EMPTY_DRAFT, name: "Weekly tidy of Notes", when: { on: "days", days: [5], time: "16:00" }, prompt: "Go through the files in /notes, the newest first. List notes that say the same thing, notes with unclear names and a better name for each, and unfinished notes worth finishing. Only suggest: do not change any file." },
  },
  {
    id: "web-watch", icon: "search", about: "Searches the web for a topic once a week and lists what is new.",
    draft: { ...EMPTY_DRAFT, name: "Topic watch", when: { on: "days", days: [1], time: "09:00" }, prompt: "Search the web for what happened in the last 7 days about [your topic]. List the few things that matter, each in one or two sentences with its date and a link. If nothing happened, say so." },
  },
  {
    id: "folder-summary", icon: "folder", about: "Reads files you put in a folder and sums each one up.",
    draft: { ...EMPTY_DRAFT, name: "New file summaries", when: { on: "file", folder: "/Inbox" }, prompt: "Read the files that changed and sum up each one in a few sentences. Say what I have to do about it, if anything." },
  },
  {
    id: "water-plants", icon: "bell", about: "Rings on the days you pick. No model, no cost.",
    draft: { ...EMPTY_DRAFT, name: "Water the plants", does: "remind", when: { on: "days", days: [1, 4], time: "18:00" }, prompt: "Time to water the plants." },
  },
];
