# Yixu Reading Companion · 宜序伴读

[English](README.md) · [简体中文](README.zh-CN.md)

Yixu is a desktop AI companion for long books. Read at your own pace, talk in the sidebar, and invite a reply to a particular passage. Background processing builds reusable book knowledge while each companion keeps its own conversations and private memories.

![Yixu icon](desktop/assets/app-icon-32.png)

## Download and start

Download the **Windows x64 portable ZIP** from the [v0.2.3 release page](https://github.com/Areebol9/yixu-reading-companion/releases/tag/v0.2.3). Extract the entire ZIP to a writable folder and double-click **Start Yixu Reading Companion.cmd**. The package includes Electron, Node.js, and the runtime dependencies for Windows 10 and 11 x64. The release page also provides the ZIP's SHA-256 checksum.

To upgrade an existing desktop copy, choose **Save and Quit**, extract the new ZIP to a fresh program folder, and start it from there. Keep your existing reading storage folder in place. The new copy uses the remembered location. If you need to find it or select it again, see [Data and privacy](#data-and-privacy).

## Read with a companion

1. The packaged bookshelf is empty. Choose **Add book** and select a TXT file you have permission to use. Open a chapter and find your reading position.
2. In **Settings → Book processing model**, choose a service or open **Advanced service settings** to enter the URL, model identifier, and your own API key. Use an OpenAI-compatible service that supports streaming and tool calls. Then use **Settings → Chat model** to choose the companion's service separately. Your provider bills you for usage.
3. Choose **Start reading together**. Chat in the sidebar or leave a comment on a paragraph and invite a reply. The reply stays with the original comment.
4. Use **Quiet mode** to pause unprompted messages while the companion continues reading with you. You can still ask questions. The app remembers this choice for the current archive.

In **Settings → Theme**, pick Coastal lighthouse, Morning grove, Mountain lake, or Moonlit window. Use **Show sidebar artwork** to turn the illustrations on or off.

In **Settings → Companion profile**, choose **Meet a new companion** to get started with a preset. The Chinese presets are 池夏 (Chi Xia), 喻小鱼 (Yu Xiaoyu), 宋清越 (Song Qingyue), 苏晏 (Su Yan), 沈恪 (Shen Ke), and 梁宵 (Liang Xiao). An English Yu Xiaoyu is also available. You can customize your companion's name and preferences. Where offered, **View personality versions** lets you preview and choose a different version for the same companion.

Use **Settings → Interface language** to choose English or 简体中文. Choosing English in a fresh, untouched archive selects the English Yu Xiaoyu. Changing the language of an established archive keeps its companion.

## Nebius and NVIDIA models

For Nebius Token Factory, use `https://api.tokenfactory.nebius.com/v1` and your own API key. Choose a model available to your account that supports streaming and tool calls, and use its supported context and output limits. See the [Token Factory documentation](https://docs.tokenfactory.nebius.com/).

## Data and privacy

Books, conversations, reading permissions, saved responses, and usage records are stored locally. A model request sends the material it needs to the provider you configured. Paragraph comments stay in the app.

The default storage folder is `%LOCALAPPDATA%\YixuReading\Desktop`. To use a different folder, select **Choose reading storage location** on the welcome screen or **Reading storage location** under the bookshelf. Choose an empty folder to start a new library, or select an existing Yixu library at its original location to continue. Switching folders keeps each library where it was. **File → Open Local Library Folder** shows your current library folder.

- **Open book folder** opens a Yixu book folder in place and saves changes to that folder. Use **Return to local library** to go back to your bookshelf.
- **Book details → Save a book copy** creates a folder you can open on another client, with the book text, saved position, saved understanding, and conversations. API keys, service settings, usage records, execution logs, private companion state, and unfinished requests stay with the original client. Share the copy only with people who can receive the text and conversations.
- To move a full reading archive, choose **Reading records → Export full backup**. On the other client, use **Add book** to open the backup JSON. It restores into a separate archive and keeps existing archives.

**Book details** shows the original TXT location. To add later chapters, choose **Update text** and select the complete TXT with the additional chapters. The earlier text and chapter order must match.

## Window and background operation

- Launching again opens the existing instance. The notification-area icon lets you reopen the window or choose **Save and Quit**.
- Minimizing stops tracking what is visible on screen. Background work already accepted can continue.
- When closing during active work, choose **Continue in Background** to finish and quit, or **Save and Quit** to stop starting new work and wait for pending replies to be saved.
- To resume paid reading work after reopening, choose **Resume reading together**.

## Build and package

Requires Node.js 24 or newer. Windows is required for the desktop package.

```powershell
npm ci --ignore-scripts
node node_modules/electron/install.js
npm run build
npm run desktop
pwsh -File scripts/package-client.ps1
```

The package script requires PowerShell 7 and writes the complete ZIP and SHA-256 checksum to `artifacts/`. It uses locked dependencies and the official Node.js distribution. The ZIP includes the sources listed in `client-core-manifest.json`, the desktop shell, compiled interface, licenses, and production dependencies.

## Agent interface

**Agent.cmd** controls the same local archive as the window and returns JSON.

```powershell
.\Agent.cmd start --headless
.\Agent.cmd status
.\Agent.cmd import .\book.txt
.\Agent.cmd command sendMessage --json '["What do you make of this passage?",false]'
.\Agent.cmd pause
.\Agent.cmd export --file .\reading-backup.json
.\Agent.cmd open
.\Agent.cmd hide
.\Agent.cmd quit
```

From source, use `node desktop/agent.cjs <command>`. Use `Agent.cmd help` to see all available commands. Set `YIXU_DATA_DIR` before launch if you need an isolated library. Use the identifiers returned by a pending command to check that operation.

```powershell
.\Agent.cmd operation "<commandId>" --archive-id "<archiveId>" --epoch "<epoch>"
```

## Current limitations

This release imports TXT books and uses one companion at a time. Long chats and large background jobs can take longer to process. Reading work queued before a pause can continue when you resume.

## Contributing and license

Report reproducible issues using sanitized diagnostics; never include API keys, copyrighted book text, or personal archives. UI changes should cover both languages and preserve the reading area. Storage changes should preserve existing records and recovery behavior.

Source is licensed under **GPL-3.0-only**. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
