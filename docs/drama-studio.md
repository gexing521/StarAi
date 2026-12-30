# Drama studio in StarAI

Choose **Infinite canvas** below **Plugin marketplace** and select a local project in the app. Canceling leaves the conversation alone. The project opens in a dedicated **Canvas creation** session with Agent and full auto permissions. Use the toolbar folder to switch projects.

Use the right rail to discuss an idea or ask for a change. Try **Create three shots in a row**, **Generate a first frame for each shot**, then **Turn the second image into a five-second clip**. You can also drag images, clips, voice recordings or Markdown/script files directly onto the canvas or into the right rail, paste screenshots, or type `@` to reference canvas cards and project files. The text model receives board text, titles, positions, connections, selection, attached reference text and recent conversation, not the pixels. Use the canvas toolbar or double-click cards to create or edit text/shots directly, inspect media in place, arrange or link multi-selections, and undo local board edits. Shift-click to select several cards and drag to move them together. Removing a card keeps its file.

For one video with two characters, try **Make a five-second video of them sparring** after generating both portraits. If the board contains several possible pairs, Shift-click the two images first. The generated video card is centered beneath its parent cards with curved connectors, and if the model cannot accept that many images, choose a compatible video model and send the request again.

Image, video, voiceover and music generation execute directly on the canvas and report the actual `¥` spend on each completed card, in the media inspector and in the turn summary. Variations keep the original. Use **Auto-arrange layout** in the toolbar to tidy connected pipelines into centered layers. Stopping skips remaining work; previously submitted jobs can still complete and incur charges. Check generation history before retrying. Results appear on the board, not in regular chat.

The project’s `Canvas/` folder stores media and board data. Reopening restores up to 200 cards and their links, including older generated images, without resubmitting jobs. Commands and approvals are not saved in the board file. Refresh reloads the saved board and discards unsaved changes.

Choose **Drama studio** for the episode workflow below. Drag the divider to resize the conversation or use the conversation button to hide it. On narrow windows it opens over the board. Pending permissions, questions and plan approvals bring it back automatically. Switching to a file or leaving the studio restores the ordinary workspace.

## Models

Open **Models** in the toolbar or click the model name in the canvas chat. Select the models for this folder and choose **Save**. **Cancel** discards edits. **Restore defaults** followed by **Save** restores these choices:

| Use | Model |
| --- | --- |
| Images | `gpt-image-2.6-sunburst` |
| Video | `minimax-h3` |
| Voiceover | `starai-doubao-seed-audio-1-5-reference` |
| Writing and canvas chat | `gpt-6.3-astra` |

Search by model name or channel. Use the arrow keys and Enter to choose a result, or Escape to go back. **Reasoning effort** follows the current text route. A route known not to support tools is disabled; unverified support is labeled. Settings apply to this folder, not to regular chat or existing jobs. The local profile keeps up to 32 folder preferences.

Image edits accept up to four reference images (32 MiB combined). For video, read the account's input ranges, duration, aspect ratios and default resolution in the model list. For example, the standard `minimax-h3` profile accepts up to nine images, while `gk-video-3.5-lk` requires exactly one first frame. A profile may also allow MP4/MOV clips, voice or music references. The current account's limits take precedence. The studio never substitutes a model to get around a limit. Reference voice on the canvas takes one image or one to six voice cards, not a mix.

The planner can inspect the board, correct references and recover a lost response before any generation starts. The rail reports what finished, which items failed and why. Check generation history first if a submission could not be verified. Paid jobs are never automatically resubmitted.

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
