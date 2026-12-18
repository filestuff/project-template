# Run and check this project

> **Not yet filled in.** This is the project's recipe for starting the app and seeing a
> change work. The first person or agent that works out the real steps writes them here and
> deletes this notice. After that, whoever finds a step wrong or missing fixes it in the
> sprint that found out, so the recipe improves with use. The template never overwrites it.

Executors read this before they start the app for `[reproduced]` evidence
(`docs/sprints/sprint-file-guide.md` §Browser evidence); the close step reads it to repeat
a check. Write commands, ports and names, never secrets: no passwords, tokens or keys.

## Install and start

- Install: <command>
- Start: <command>, and where it listens (port, URL)
- Env files it needs: <file names, and which values come from where>
- Seed data and test accounts: <by name only, and the command that creates them>

## Exercise a change

- Entry points: <the pages, routes, commands or endpoints a change is usually seen through>
- Tests by layer: <unit: command · integration: command · end to end: command>

## Healthy

- <what you see when it is up: a URL that answers, a log line, a status endpoint>

## Known-flaky checks

- <check>: <what to do about it, for example "re-run once before investigating">

## Stop

- <how to stop what you started, and which ports or processes to free>

---

Do not report that something works without the steps you ran and what you saw.
