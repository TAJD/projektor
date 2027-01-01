---
title: "Writing in Markdown"
description: "What you can write in wiki pages, issues and comments, and how it is shown."
---
Wiki pages, issue descriptions and comments are written in Markdown, including tables. A shared
page shows them the same way.

- A line holding only a web address becomes a link card for signed-in readers.
- A code block marked `mermaid` is drawn as a diagram.
- On wiki pages, `[[Page title]]` or `[[Page title|link text]]` links to another page. The page
  linked to lists it under "Linked from".
- `- [ ] text` is a checklist item. If you can edit a wiki page, you can tick its boxes while
  reading it; ticks are saved together after a short pause.

## Callouts

A quote whose first line is only `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or
`[!CAUTION]` is shown as a labelled box. It is the same syntax GitHub uses.

```markdown
> [!WARNING]
> Take a backup first.
>
> - Lists, code and links work inside.
```

Any other quote stays an ordinary quote. To show a marker as text, write it as `\[!NOTE]`.
