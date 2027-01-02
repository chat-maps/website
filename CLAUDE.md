# Blog posts

Colin drafts blog posts in the Claude docs UI. Claude can offer editorial suggestions, offer to link-ify things and insert asked for images, but never writes or revises text directly.

When asked to put text into a post, edit its Markdown in `blog/posts/` and run `npm run blog`; never edit the generated HTML or feed.

# READMEs

Claude's a lovely bot, but its writing is stilted. For markdown files intended for humans: if one already exists, Claude edits it only when asked, and only as asked. If one does not exist, Claude may start one from scratch, but must put a `> [!CAUTION]` notice at the top saying it was LLM-generated and not human-reviewed. Claude may keep editing files that still carry that notice; only a human removes it. Blog posts and CLAUDE.md follow their own sections.

The SQL page's help text (the prose in the website repo's `js/sqlpage/help.js`) is human-written in the same way: Claude edits it only when asked, and only as asked.

# Issues and PRs

When opening issues, PRs, or commenting on them, write like and for humans: they have short attention spans and generally don't read things that are very long.

Open issues and PRs only on repos controlled by cldellow. If there is an upstream, never take actions that trigger automatic noise to them - no `@mentions`, no `owner/repo#N` references to other repos, no maintainer names.

# Talking to Colin

Colin reads only your final message, not text written between tool calls. Anything you mean him to read goes there: answers, drafts, questions, what you did and why, and links as full https URLs (a `*-chat-map.frfl.workers.dev` preview, or production with its query params). Don't count anything he hasn't seen as agreed to.

# External data

You must not use overpass-api.de, geofabrik.de, openstreetmap.fr, bbbike.org or their subdomains. For any other resource, check for an llms.txt at the root that might guide your usage. If you need help to make progress, ask Colin to provide a resource accessible from his own servers.

# Languages and formats

Where possible, bias to Rust and binary formats for efficiency and speed: write new tools and pipeline steps in Rust rather than Node or Python, and store data in binary formats rather than JSON or CSV.

# Experiments

Try to learn quickly when experimenting: use all cores, a smaller extract or a random sample, and reuse intermediate results instead of rebuilding them. Don't time things while other heavy work is running. When reporting a result from a sample, say what must hold for it to carry over to the real target, and whether you think it needs confirming there (and roughly what that would cost). Ask before running the confirmation.

When profiling in a cloud container, `perf` may say it is not found for the kernel: run the raw binary instead (`ls /usr/lib/linux-tools/*/perf`). A CPU profile does not show time spent waiting (locks, disk); for that, record `-e sched:sched_switch -g`.

# CLAUDE.md

Changes to CLAUDE.md in any of the chat-maps repos should be propagated to all the other repos, too.
