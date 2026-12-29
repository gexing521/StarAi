# Drama studio in StarAI

Open a local project and choose **Drama studio** in the sidebar. It opens beside the current chat. If no folder is available, choose one when prompted. The entry can be hidden under sidebar settings. No second login, external server or separate Oh Story installation is needed.

## Working on an episode

1. In an empty project, describe the story or name an existing script file. **Start the first episode** sends a writing request to the Agent. It does not request paid media. Existing episodes appear in the episode picker.
2. Use **Overview** to inspect scenes, designs, progress and the latest cut. In **Shots**, choose **Edit shot**, describe the change and send it. The request identifies the episode, source document and stable shot ID. Check the Agent's changes in chat and the board. The studio rereads files during a running turn, when the turn ends and on manual refresh.
3. Choose a shot, then use **Assets** to attach image references. Switch versions on a card or use **Canvas** to inspect scene, asset and shot links. Drag the background to pan, scroll to zoom and double-click a node to open its source.
4. Review the targets, prompts and references before sending an image, video or audio request. These are messages to the existing Agent, not direct provider calls. The Agent uses the current account, tools and permission settings. Video and audio requests ask for a cost quote and explicit price approval in chat. Check the conversation for any approval or file-access request.
5. **Jobs** checks for matching output files, not just a completed turn. If an output is unverified, check chat and refresh before requesting it again. Use chat to stop a running turn or manage the prompt queue. The studio does not automatically resubmit requests.
6. In **Edit**, choose a video or still for each shot, reorder the rows, then review the sources for the final cut. Assembly requires at least two shots and available local editing tools. The Agent is asked to write an MP4 and cut list without buying extra renders or installing tools.

Files persist in the project. Selections, layout, ordering, references and job history are scoped to the episode in the open session tab. Closing the tab or reloading the app clears that temporary state, not the files or chat.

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
