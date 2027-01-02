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

## Code blocks

Name a language after the opening fence to colour the code:

````markdown
```python
print("hello")
```
````

Every code block on a page, an issue, a comment, a shared page or in the editor preview has a
**Copy** button that copies the code exactly. The block editor shows its own code blocks plain.

The languages are Bash, C, C++, C#, CSS, Diff, Dockerfile, Go, INI and TOML, Java, JavaScript, JSON,
Markdown, PHP, PowerShell, Python, Ruby, Rust, shell sessions, SQL, TypeScript, HTML and XML, and
YAML. Short names such as `js`, `ts`, `py`, `sh` and `yml` work too.

A block with no language, or one that is not listed, stays plain. So does a block longer than
30,000 characters, to keep the page responsive.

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
