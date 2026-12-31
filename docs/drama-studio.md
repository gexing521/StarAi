# Infinite canvas and Drama studio in StarAI

Choose **Infinite canvas** below **Plugin marketplace**. The library opens without starting a chat or creating a blank board. Choose **New canvas** or open an existing one. When the canvas assistant shows **Connected**, type an instruction or pick an example. Examples fill the message box so you can edit them before sending. If the assistant cannot connect, select **Retry**. You can still edit the canvas by hand.

Use **New chat** in the assistant header to start a fresh conversation about the same canvas. Open **History** to see this canvas's chats. A check marks the current chat. Select a chat to switch, use the pencil to rename it or use the trash icon and confirm to delete it. You can search by name when there are more than six chats.

Deleting a chat removes its messages and keeps the canvas and its contents. If you delete the current chat, the assistant opens the most recently updated chat on this canvas or starts an empty one. Switching chats keeps the editor open. If the canvas changes or disconnects during a request, check the open board and any changes already made before continuing.

Choose **My canvases** in the editor menu to switch boards, or close Infinite canvas to return to your original chat. Canvas conversations do not appear among project tasks, search results or tray shortcuts. Older chats remain ordinary chats; opening their boards starts a separate history.

Change the theme in StarAI settings. The library, assets and editor follow StarAI's light or dark mode, including system changes when following the system. Switching colors keeps the canvas open and preserves your selection. Grid style and image information remain in the canvas appearance menu.

Every project and temporary chat opens the same private canvas library in this desktop profile. StarAI brings existing desktop boards and assets together on first open and keeps the original files. Each board retains its own assistant history. The library stays out of the project list. The bundled [Infinite Canvas](https://github.com/basketikun/infinite-canvas) CLI needs no separate installation or MCP configuration. Data lives in the desktop profile, not the project folder. Export important work before clearing application data. The former Web library and old board files are not imported, converted or deleted. Use a previously exported Infinite Canvas archive to bring work into the local library.

The **StarAI Desktop** group uses the signed-in account with the four defaults listed below. Review the model and settings before choosing **Generate**. Manual text, image, video and audio requests submit immediately, including reruns. Neither manual nor authorized Agent requests open a billing dialog. Normal charges apply. To use reference voice, connect one image or one to six recordings to the audio node. A separate, manually configured channel needs a browser-compatible provider. The ordinary conversation retains its own selected model and permissions.

In **Settings → Preferences**, choose **Default video model** from the current account's supported models or your own channels. New video nodes and the canvas Agent use this selection unless you specify a model. If your model becomes unavailable, choose a replacement before generating again.

**Image quality** defaults to **Extra High** (`xhigh`). The first upgrade changes the previous Auto preset once, unless Extra High was disabled. Other quality choices and the image resolution are preserved. You can choose Auto again. The StarAI image service uses the resolution for its generation request. Custom channels can use the separate quality setting if supported.

With an editor open, the Agent uses canvas nodes for image, video and voice generation. Select a frame and try “Set up a video shot using this frame, but don't run it yet.” To render, ask it to run the prepared shot. The Agent checks pending images every 20 seconds and videos every 60 seconds. If the editor is unavailable, open the intended canvas before continuing.

The Agent builds from left to right. Notes start in a row. Shots from the same reference stack to its right, leaving room for each shot's video in the next column. Adding work leaves earlier cards in place. To tidy an existing sequence, select it and ask “Arrange these shots and videos from left to right, one shot per row. Keep everything else in place.” Rearranging cards does not run generation.

For images and videos requested through the Agent, use the control on the node during the five-second countdown to withdraw the request. The Agent will not retry it automatically. Once generation starts, you cannot cancel it. Stopping the chat leaves the job running. You can leave the canvas page and switch projects while work continues. Return to Infinite canvas to resume the same editor during a task. Keep StarAI running and avoid switching boards until the result appears.

For an edit such as “Trim the clip and put the shorter cut next to the original,” the Agent can copy the source into session scratch, edit it locally and place the finished file as a new asset and node. It can also insert current image attachments or supported media from the workspace. The original stays on the board. Asking for feedback or alternative prompts alone does not request a render.

## Episode projects

In the title bar choose **Drama studio** and select a local project. Canceling leaves the conversation alone. The project opens in a dedicated **Drama studio** session with Agent and full auto permissions. Use the toolbar folder to switch projects.

Choose **Drama studio** for the episode workflow below. Drag the divider to resize the conversation or use the conversation button to hide it. On narrow windows it opens over the board. Pending permissions, questions and plan approvals bring it back automatically. Switching to a file or leaving the studio restores the ordinary workspace.

## Models

Open **Models** in the studio toolbar or click the model name in the studio chat. Select the models for this folder and choose **Save**. **Cancel** discards edits. **Restore defaults** followed by **Save** restores these choices:

| Use | Model |
| --- | --- |
| Images | `gpt-image-2.6-sunburst` |
| Video | `minimax-h3` |
| Voiceover | `starai-doubao-seed-audio-1-5-reference` |
| Writing and studio chat | `gpt-6.3-astra` |

Search by model name or channel. Use the arrow keys and Enter to choose a result, or Escape to go back. **Reasoning effort** follows the current text route. A route known not to support tools is disabled; unverified support is labeled. Settings apply to this folder, not to regular chat or existing jobs. The local profile keeps up to 32 folder preferences.

Image edits accept up to four reference images. For video, read the account's input ranges, duration, aspect ratios and default resolution in the model list. The studio never substitutes a model to get around a limit.

For dialogue, choose **Voiceover** on a shot, type the lines, then review the request. The reference model needs a recording or picture you have permission to use. Select an existing file or add it to the episode's `素材` folder and refresh. For speech without a reference choose the text-only voice model. Background music remains a separate action.

## Working on an episode

1. In an empty project, describe the story or name an existing script file. **Start the first episode** sends a writing request to the Agent. It does not request paid media. Existing episodes appear in the episode picker.
2. Use **Overview** to inspect scenes, designs, progress and the latest cut. In **Shots**, select a card to see its details. **Edit shot** focuses the existing chat input without replacing your draft. The chip names the shot for the next regular text message. Remove it to send a normal message. The Agent receives the episode, source line, stable ID, references and selected take. The chip clears on acceptance or when you leave the episode. Open **Full request** in the studio chat to inspect the instructions. The board rereads files during a running turn, when the turn ends and on manual refresh.
3. Choose a shot, then use **Assets** to attach image references. Switch versions on a card or use **Canvas** to inspect scene, asset and shot links. **Focus current** frames the selected node or first shot at reading size. **Fit all** shows the graph. Drag the background to pan, scroll to zoom and double-click a node to open its source.
4. Review the targets, prompts and references before sending an image, video or audio request. These are messages to the existing Agent, not direct provider calls. The Agent uses the current account, tools and permission settings. Video and audio requests ask for a cost quote and explicit price approval in chat. Check the conversation for any approval or file-access request.
5. Keep working on the same board after confirmation. Shot cards show progress and **Jobs** counts active requests. Only matching files count as results, not a completed turn. If an output is unverified, check chat and refresh before requesting it again. Use chat to stop a running turn or manage the prompt queue. The studio does not automatically resubmit requests.
6. In **Edit**, choose a video or still for each shot, reorder the rows, then review the sources for the final cut. Assembly requires at least two shots and available local editing tools. The Agent is asked to write an MP4 and cut list without buying extra renders or installing tools.

Project files remain the source of truth. The local StarAI profile remembers shot order, chosen takes, reference links and node positions by project, worktree and episode. The last episode, view, selection, zoom and up to 40 recent job records are specific to the conversation. Reopening the tab restores these choices, not an instruction to edit or generate. A missing explicit cut source needs a new choice. If local storage is unavailable, keep the tab open. The bounded local cache is not a backup or a sync service; it does not store document text, chat content, prompts, credentials or preview URLs.

## File format

The reader recognizes Oh Story `short-drama/v1` filenames under `剧集/<episode>/` and top-level `EP01/`-style folders. Use the literal names below, even if the story is in another language:

```text
剧集/EP01/
  剧本.md
  视觉设定.md
  分镜.md
  图片提示词.md
  视频提示词.md
  剪辑单.md
  制作成果/SHOT-001-<job-id>.png
  制作成果/成片/成片-<job-id>.mp4
```

One recognized document is enough to start. For example, in `分镜.md`:

```markdown
## SHOT-001 · Last train
- 来源：EP01-SC01
- 时长：4秒
- 景别：Close-up
- 关联资产：IMG-A
### 首帧提示词
> A passenger holding a folded letter at a rain-streaked train window.
```

Use `## EP01-SC01 · Station` in the script, `## IMG-A · Passenger` in image prompts and `## MOTION-A · Arrival` with `- 分镜：SHOT-001` in video prompts. Keep identifiers unique. A diagnostic links to its source line.

The studio reads up to 100 episode candidates, 512 KiB and 500 second-level entries per document, and 500 media files per selected episode. It looks at the episode root and up to 48 directories under `制作成果`, `素材` and `媒体`. It does not browse external URLs. The normal file viewer and the Agent remain subject to StarAI's permissions.

## Attribution

The React boards, canvas, timeline and Markdown parser are adapted from [zenstory-ai/oh-story-dsh](https://github.com/zenstory-ai/oh-story-dsh/tree/30ed909dff448e93890f19e912dbe4733393be02/packages/dsh-plugin/src/client), copyright 2026 worldwonderer, under the [MIT license](../apps/desktop/resources/licenses/oh-story-dsh-MIT.txt). StarAI supplies the session, project reader, media previews, dispatch, status tracking and translations. The DSH service and credential adapters are not embedded.

The embedded CLI and its workbench are built from `basketikun/infinite-canvas` at `f14f2fc180f1473443b369fa548705c195a41911` (MIT). To refresh the archive, native lock bindings and notices, build `@pi-desktop/shared` first, run `node scripts/vendor-infinite-canvas.mjs` from the repository root and run the Infinite Canvas CLI and studio Electron tests. Normal builds and startup use the checked-in resources.
