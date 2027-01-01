/* Notes that start with their headings already there. PURE: the day is passed in, in words and as a file name. */

export interface NoteTemplate { id: string; name: string; icon: string; /** The file it is kept in, so "today" opens the same note twice. */ file: string; text: string }

export function noteTemplates(iso: string, day: string): NoteTemplate[] {
  return [
    { id: "today", name: "Today", icon: "calendar", file: `${iso}.md`, text: `# ${day}\n\n## To do\n\n- [ ] \n\n## Notes\n\n` },
    { id: "meeting", name: "Meeting", icon: "agents", file: `meeting-${iso}.md`, text: `# Meeting, ${day}\n\n**With:** \n\n## What was said\n\n- \n\n## Decided\n\n- \n\n## To do\n\n- [ ] \n` },
    { id: "project", name: "Project", icon: "folder", file: "project.md", text: "# Project\n\n**Goal:** \n\n**Done when:** \n\n## Steps\n\n- [ ] \n\n## Links\n\nLink another note with [[its title]].\n" },
    { id: "compare", name: "Comparison", icon: "layout", file: "comparison.md", text: "# Comparison\n\n| | First | Second |\n| --- | --- | --- |\n| Price | | |\n| Good | | |\n| Bad | | |\n\n**Pick:** \n" },
  ];
}
