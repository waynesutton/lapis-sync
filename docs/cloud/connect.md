# Connect your Lapis

Back up your first chat, then check what reached the cloud. You’ll need access to a Lapis Sync deployment and a paired Lapis One.

## Get the device ready

New device? Follow [Pamir’s pairing guide](https://docs.pamir.ai/getting-started). If you don’t have a backup site yet, [host your own copy](/docs/hosting). The public docs work without a login. Each deployment keeps its backups behind sign-in.

## Save the device token

Open [Devices & tokens](/devices) on your deployment and add the device. Save both configuration lines when they appear. The token appears once. It can upload backups, and it can’t read them back unless you choose Allow restore. Keep it in a password manager.

## Run the first backup

Open the private [Setup guide](/guide) on your deployment. It fills in your site URL and walks you through installing the device scripts. Review what the agent plans to upload before approving. Preview the file list before sending any files.

A chat backup and a file upload are separate jobs. Pick a chat schedule in the guide and confirm it on Lapis. Check [Sync log](/sync-log) for a successful run, then open [Chats](/chats) and look for a conversation you recognize.

Keep the chat that created the scheduled task. Archiving it pauses the sync, and restoring the chat leaves the task off until you resume it. From Lapis software v1.2.0 your agent can archive chats and delete scheduled task chats too, so tell it to leave this one alone when you ask for a tidy-up. [Pamir’s notes on archiving](https://docs.pamir.ai/chats#archive-or-delete-a-chat)

## Check the result

Open [Files](/files) to check a workspace and [Snapshots](/device) to inspect the latest settings. If the device checked in but the chat is missing, [check the backup](/docs/verify).
