---
name: lapis-webapps
description: "Designs and builds web apps that run on a Lapis One and open from Settings > Web apps in the Lapis app. Use when someone asks for a web app, dashboard, panel, form or browser tool on their Lapis, or wants an existing one to match the Lapis Sync look. Do not use for apps on the built-in 400 x 240 black-and-white screen."
---

# Lapis web apps

Read [DESIGN.md](DESIGN.md) in this folder before you write any code, then follow it. It has the design rules, the Lapis runtime rules, a tested Python starter app and the checks to run before you finish.

1. Agent: Confirm the request is for a browser app. For the built-in screen, run `lapis hw` and use the screen guide instead.
2. Agent: State the app's one main job in a sentence. Ask only about choices that change what you build.
3. Agent: Copy the starter from DESIGN.md into a new folder and replace its example list with the real job.
4. Agent: Run the checks at the end of DESIGN.md.
5. Agent: Tell the user the app's name and port in **Settings > Web apps**, how to stop it and what you didn't test.

What the user asks for in the chat overrides DESIGN.md. Change an existing app's look only when they ask.
