# Web app design

Give your Lapis one file and the web apps it builds will share a look, open on your phone and handle errors. The design matches Lapis Sync.

![The starter app from the design file, in light and dark](/docs/images/webapps-starter.png)

The design file covers colors, type, layout and accessibility, plus what a server needs to appear in **Settings > Web apps**. It includes a small list app that runs on the Python already on your Lapis. This page is for apps you open in a browser. For the built-in display, use the [UI gallery](/docs/gallery).

## Use it in one chat

1. You: Download the [design file](/docs/lapis-webapps-design.md).
2. You: Start a new chat in the Lapis app and attach the file.
3. You: Send the message below with your own idea in it.
4. Agent: Build the app, start its server and tell you its name and port.
5. You: Open **Settings > Web apps** in the Lapis app and choose it.

```prompt
Read the attached design file and follow it. Build me a small web app that keeps a shopping list. Tell me what to open in Settings > Web apps.
```

## Keep it on your Lapis

Install it as a skill so you don't have to attach the file each time.

1. You: Open **Terminal** in the Lapis app and run the command below. It downloads two text files from [the project on GitHub](https://github.com/waynesutton/lapis-sync/tree/main/skills/lapis-webapps).
2. You: Start a new chat and send the message below it.
3. Agent: Read the skill, then build the app.

```sh
mkdir -p ~/.agents/skills/lapis-webapps && cd ~/.agents/skills/lapis-webapps && curl -fsSO https://raw.githubusercontent.com/waynesutton/lapis-sync/main/skills/lapis-webapps/SKILL.md && curl -fsSO https://raw.githubusercontent.com/waynesutton/lapis-sync/main/skills/lapis-webapps/DESIGN.md && ls -l
```

Send this in the new chat, with your own idea in it:

```prompt
Use the lapis-webapps skill in ~/.agents/skills/lapis-webapps. Build me a small web app that keeps a shopping list.
```

To use it for every web app, ask your agent to add this line to `~/projects/AGENTS.md`:

```prompt
When I ask for a web app, dashboard or browser tool, read ~/.agents/skills/lapis-webapps/DESIGN.md first and follow it.
```

Run the install command again to get a newer version. It replaces both files.

## Make it yours

Edit your copy of `DESIGN.md`. To change the look, edit the color values in three places: the block at the top, the Themes table and the starter's `app.css`. Keep the Security section as it is.

## If something goes wrong

- **The app isn't in the list.** Its server must be running on port 1024 or higher and answer plain `http://`. Ask your agent to check that it is still running.
- **It stopped after a while.** A server started in a chat can stop when the chat goes quiet or the Lapis restarts. Ask your agent to keep it running as a service.
- **It says "Open this app from Settings > Web apps."** The starter accepts only local addresses. Open it from that list.
- **The fonts look plain.** The agent downloads two fonts when it builds the app. If that failed, the app uses your system fonts.

[Official web app notes from Pamir](https://docs.pamir.ai/terminal) · [Agent skill file](/docs/lapis-webapps-skill.md)
