# 公众号文章同步

宣传组发完公众号文章后，用浏览器书签把文章同步到网站。微信没有接口能读取已群发的文章，微信也会拦截服务器直接打开文章网页，所以由编辑在自己的浏览器里读取文章，再交给服务器处理。

```
编辑的浏览器（公众号文章页）
  └─ 书签“同步到官网”：读取标题、发布时间、封面和正文，提交到内部表单
内部表单（AWS 斯德哥尔摩，堆栈 awdpi-wechat-sync）
  └─ 编辑核对信息，确认分类（AI 预先选好），选原创或转载，输入团队密码 → 存入 S3，启动 GitHub 工作流
GitHub 工作流 wechat-import.yml
  └─ 下载图片并转成 WebP，清理正文，生成 content/stories/<名称>.html，翻译成英文（content/stories-en/），检查网站能生成，提交到 main，发布网站
```

编辑看到的使用说明在内部表单的首页上，地址是堆栈输出的 `Endpoint`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `aws/src/bookmarklet.js` | 书签脚本。首页把它变成书签网址，改动后重新部署堆栈，编辑要重新拖一次书签 |
| `aws/src/index.mjs` | 内部表单：首页（书签安装页，按打开它的浏览器显示对应的说明）、核对页、提交、进度页 |
| `aws/src/awdpi-logo.png`、`awdpi-favicon.png` | 页面上的标志和网页图标，从 `static/img/` 复制；页面不从别处加载任何东西，所以直接嵌进页面 |
| `aws/src/classify.mjs` | 用 AI 建议分类和卡片介绍（AWS 斯德哥尔摩的 DeepSeek V3.2） |
| `aws/src/extension/` | Chrome 扩展“AWDPI 公众号同步”（见下面“Chrome 扩展”）。表单在 `/extension.zip` 打包下载，填好表单地址 |
| `aws/src/reprint.mjs` | 判断文章是不是从别的公众号转载的（扩展和批量导入共用） |
| `classify-all.mjs` | 给已有的全部文章分类 |
| `translate.mjs` | 把文章翻译成英文，放进 `content/stories-en/` |
| `import-drafts.mjs` | 批量导入：把书签留下的草稿一次导入（补积压的文章用） |
| `aws/template.yaml` | AWS 资源：HTTP API、Lambda、S3 桶、GitHub 工作流用的角色 |
| `import.mjs` | 导入程序，由工作流运行 |
| `layout.mjs` | 让手机排版在网页上不错位 |
| `status.sh` | 工作流写进度，编辑的进度页会显示 |
| `../../.github/workflows/wechat-import.yml` | 导入工作流 |

## 导入时做什么

- 只接受 AWDPI 公众号（`__biz` 为 `Mzg3MjY5ODAyNA==`）的文章，表单和导入程序各检查一次。
- 去掉只在微信里有用的内容：脚本、公众号名片、小程序卡片，以及旧网站导入时去掉的样式标记、正文顶部的标题图、"END"、"Avoice海外华人女性保护项目介绍链接"。视频和音频换成指向公众号原文的链接。
- 公众号的排版是按手机屏幕设计的，网页上更宽，所以做两处调整（`layout.mjs`）：图片恢复编辑设置的宽度（微信会把它换成编辑电脑上量到的像素宽度）；图文并排的一栏里，图片用负的下边距往下伸出 10 像素以上、而且下面没有别的内容要叠上来的，把这个边距去掉，否则网页上图片会压住下一段文字。
- 图片消息（只有一段文字、配图在轮播里的帖子）：书签会把轮播里的图片接在文字后面一起读取。
- 下载正文里的所有图片，包括背景图和 SVG 里的图片，转成 WebP：大于 50 KB 的有损压缩（质量 60），小 PNG 无损，其他小图质量 80；转换后反而更大的保留原图。
- 每张图片只存一份，规则见仓库 README 的"加一篇文章"。
- 文章名称和旧导入一样：发布日期（北京时间）加标题 SHA-256 的前 4 位，例如 `20261118-1a2b`。front matter 里记下 `wechat_id`，同一篇文章再提交时替换原来那篇，网址不变。
- 分类：核对页上的下拉框预先选好分类，编辑确认或改掉。标题里的栏目名对上 `data/story_categories.json` 里 `rules` 的固定规则的，直接按规则定（例如有"她视角"的归她视角）；其余由 AI 看标题和正文开头选，推荐和合作栏目只在规则列出的几类里选。分类、定义和规则都从这个文件读，改了最多 5 分钟后核对页就用新的。AI 调用失败时下拉框留空，由编辑自己选。
- 卡片介绍（`description`）：编辑在公众号后台写了摘要的，用摘要；没写的（微信会把正文开头当摘要），用 AI 从正文里原样摘的一两句。AI 摘的句子要在正文里找得到才会用，不会出现 AI 自己写的话。
- 编辑选了"转载"的，必须勾选已获授权才能提交，文章的 front matter 里会有 `reprint: true`。
- 已有中英文单独版本（`content/<语言>/stories/`）的文章不会被覆盖，要手动更新。

## Chrome 扩展：扫码登录就自动同步

不想每篇点书签的话，装这个扩展。编辑用 Chrome 扫码登录公众号后台后，扩展自动把官网上还没有的新文章同步过去，不用再点任何东西。安装说明在表单首页上（下载 `/extension.zip`，在 `chrome://extensions` 打开开发者模式，把 zip 直接拖进去，点扩展图标输入一次团队密码；拖不进去或用 Edge 时，解压后点“加载已解压的扩展程序”）。zip 里的文件必须放在最外层，不能套文件夹：Chrome 拖入安装只在最外层找 `manifest.json`，找不到就报“Could not unzip extension for install”。

为什么这样做：微信没有接口能读群发的文章（`freepublish` 只返回没开群发通知的，而且 2025 年 7 月起只给企业认证账号用），服务器打开文章页会被微信的验证拦住。所以文章只能在编辑自己的浏览器里读。每篇文章发出去之前一定有人扫码登录了后台，扩展就借这次登录，不需要也不做“保持登录”。

扩展做什么：

1. 公众号后台的页面打开时（`backend.js`，最多每 2 分钟一次；后台开着时每 5 分钟一次；或在扩展里点“立即检查”），用编辑自己的登录读一页发表记录（后台“发表记录”页面自己用的请求 `/cgi-bin/appmsgpublish?sub=list&type=101_1`，每页 10 次群发）。
   发表记录里的文章链接是短链接（`https://mp.weixin.qq.com/s/<代码>`），不带 `__biz`、`mid`、`idx`。所以文章编号用记录里的 `appmsgid` 和 `itemidx`，公众号编号从后台页面自己的脚本里读（`wx.commonData` 的 `uin_base64`，AWDPI 是 `Mzg3MjY5ODAyNA==`）。群发（`publish_type` 101）的时间在 `sent_info.time`；只发表、没有群发的（`publish_type` 1，比如用“转载”按钮转的文章）在 `publish_info.create_time`。
2. 问表单 `/ext/known` 哪些文章官网已经有了（按文章名称或 `auto/` 里的记录）。碰到已有的就不再往前翻，最多翻 3 页。只看比官网上最新那篇新、而且 60 天以内的文章；删除了的不看；不是 AWDPI 公众号的不看；贴图、视频、短内容不看（`item_show_type` 不是 0）。后台标为转载的（`copyright_type` 2）会告诉表单，表单一律先存草稿等核对。读到了文章但认不出编号或时间时，扩展会报告“公众号后台可能改版了”，而不是“没有新文章”。
3. 每篇新文章在一个不抢焦点的标签页里打开，运行书签的读取代码（`reader.js`，表单打包时从 `bookmarklet.js` 生成：同样的读取，只是把读到的内容交回扩展而不是提交表单），读完关掉标签页。
4. 交给表单 `/ext/submit`：没有转载迹象（`reprint.mjs`：“以下文章来源于”卡片，或正文写着转载自等）、分类能自动选出（栏目规则或 AI）的，直接发布（和核对页提交一样进 `inbox/`、启动导入工作流），并在 `auto/<__biz>-<mid>-<idx>.json` 留记录，免得网站还在生成时又发一次。可能是转载的、或 AI 没选出分类的，存成草稿，扩展通知编辑打开 `/review/<编号>`（就是平时的核对页）确认后再发。
5. 完成后弹出通知：提交了哪几篇、哪几篇要核对、哪几篇没读到。扫码登录后第一次检查即使没有新文章也会通知一次。

扩展不保存、也不发送公众号的登录信息；交给表单的只有文章内容，和书签一样。扩展用团队密码换一个一年有效的签名令牌（`/ext/login`，和“记住这台电脑”同一个密钥），换密码后所有扩展都要重新输入。

可能出的问题：

- 文章页出现微信验证：第一次会把那个标签页留着，编辑可以在里面点书签；同一篇最多试 3 次。
- 发表记录接口是后台网页内部用的，微信没有公开，改版就可能失效。失效时扩展会通知“没有读到发表记录”，先用书签同步，再改 `backend.js`。
- 用手机“订阅号助手”或定时群发发出的文章，等下次有人在装了扩展的电脑上登录后台时同步。

修改扩展：改 `aws/src/extension/` 里的文件，提高 `manifest.json` 的 `version`，重新部署堆栈。扩展会在弹窗里提示有新版本，编辑到表单首页下载新版，在扩展程序页面移除旧版、装新版、再输入一次团队密码。改了 `bookmarklet.js` 的话，确认 `index.mjs` 的 `readerSource()` 还能从中生成 `reader.js`（不能的话下载 `/extension.zip` 时会报错）。扩展弹窗的“更多 → 试运行”会读最新的一篇，走完导入流程但不发布（工作流的 dry run），可以用来检查整条链路。

## 英文版

每篇中文文章都有一份 AI 翻译的英文版，在 `content/stories-en/<同一个文件名>`。`hugo.toml` 先挂载这个文件夹，所以英文网站显示英文版，中文网站显示原文；还没有英文版的文章，英文网站照常显示中文。英文页面顶部会写明"由 AI 从中文翻译"，并链接到中文原文。

- 模型：AWS 斯德哥尔摩的 Qwen3 235B（`qwen.qwen3-235b-a22b-2507-v1:0`）。只翻译含中文的文字，图片、排版、链接不动；标题和卡片介绍也翻译。图片里的文字不翻译。
- 自动检查：文字分段编号后交给模型，每段都要交回、而且不能还是中文；不合格的段先让 Qwen 重译一次，再交给 DeepSeek V3.2，仍不合格的保留中文并计数。不含中文的段落（空段、表情、数字）不交给模型。
- 固定译名在 `data/translation_glossary.json`，例如 她视角 = Her Perspective。改了以后，新翻译的文章用新译名；已经翻好的要重译才会改。
- 同步新文章时，导入工作流会自动翻译这一篇；重新同步的文章会重译。顺便补译最多 20 篇还没有英文版的旧文章。翻译失败不影响导入，英文网站先显示中文，下次导入时补上。
- 费用：全部约 600 篇约 4 美元，以后每篇不到 1 美分。

手动翻译（管理员，`awdpi` SSO 账号）：

```bash
AWS_PROFILE=awdpi node translate.mjs ../..                         # 翻译所有还没有英文版的文章
AWS_PROFILE=awdpi node translate.mjs ../.. --slugs 20261123-3767 --redo   # 重译某几篇（例如改了中文原文或译名）
```

译文有错的，直接改 `content/stories-en/` 里的文件；但这篇重新同步或用 `--redo` 重译时，手改的内容会被覆盖。

## 管理

部署或更新 AWS 部分（需要 AWS CLI 和 SAM CLI，`awdpi` SSO 账号）：

```bash
cd tools/wechat-sync/aws
SAM_CLI_TELEMETRY=0 AWS_PROFILE=awdpi sam deploy
```

团队密码存在 SSM 参数 `/awdpi/wechat-sync/password`（SecureString）。每台电脑第一次提交时输入一次；勾选"记住这台电脑"后，浏览器保存一个一年有效的签名 Cookie（`awdpi_sync`，HttpOnly、SameSite=Lax），这台电脑上的核对页就不再显示密码框。签名用当前密码生成，所以**更换密码后，所有记住的电脑都要重新输入一次**。在核对页点"不是你自己的电脑？"（`/forget`）可以让某台电脑忘记。查看或更换：

```bash
aws ssm get-parameter --profile awdpi --region eu-north-1 --name /awdpi/wechat-sync/password --with-decryption --query Parameter.Value --output text
aws ssm put-parameter --profile awdpi --region eu-north-1 --name /awdpi/wechat-sync/password --type SecureString --overwrite --value '新密码'
```

表单启动工作流用的 GitHub 令牌存在 `/awdpi/wechat-sync/github-token`（SecureString）。令牌只需要这个仓库的 Actions 读写权限。没有令牌或令牌失效时，提交仍会保存，进度页显示"已收到，管理员会手动处理"，管理员在 Actions 页面手动运行 "Import WeChat article"，填进度页底部的编号即可。改动后最多 5 分钟生效。

手动运行，或只试运行不提交：

```bash
gh workflow run wechat-import.yml -f id=<编号>
gh workflow run wechat-import.yml -f id=<编号> -f dry_run=true
```

给已有文章分类（管理员，需要 `awdpi` SSO 账号；在 `tools/wechat-sync` 下先运行 `npm ci`）：

```bash
AWS_PROFILE=awdpi node classify-all.mjs ../.. 结果.json            # 只问 AI，不改文件；中断了再运行会接着做
AWS_PROFILE=awdpi node classify-all.mjs ../.. 结果.json --write    # 把分类写进还没有分类的文章，没有介绍的补上介绍
```

规则和 AI 的分工同上：按栏目规则定的不问 AI 分类（但仍让 AI 摘介绍）。`--redo` 重新分所有文章并覆盖已有分类（人工改过的也会被覆盖，慎用）；`--excerpts` 只给没有介绍的文章再取一次介绍。约 500 篇文章花费约 0.6 美元。AI 对自己的判断总是说"很确定"，所以这个把握程度没有参考价值，核对时按"AI 分类和标题栏目名对不上"的优先看。

批量补文章（例如补上积压的几十篇）：编辑逐篇打开文章、点书签，看到核对页就关掉，不用提交；书签留下的草稿保存 2 天。然后管理员：

```bash
aws s3 sync s3://awdpi-wechat-sync-302659308749/drafts/ 草稿目录 --profile awdpi
node import-drafts.mjs ../.. 草稿目录 报告.json --dry-run   # 先看会导入、跳过和暂不导入哪些
node import-drafts.mjs ../.. 草稿目录 报告.json
```

已在网站上的会跳过；像是从别的公众号转载的（有"以下文章来源于"卡片，或正文写着转载自）先不导入，列在报告里，确认有授权后在核对页正常提交。导入完生成网站检查一遍，再提交到 main。

从网站上删掉一篇同步过来的文章：删除 `content/stories/<名称>.html`、它的英文版 `content/stories-en/<名称>.html` 和 `static/media/stories/<名称>/`，提交到 main。`shared/` 里的图片可能还有其他文章在用，不要删。

数据保存：核对前的草稿 2 天后自动删除，提交的文章和进度 90 天后自动删除，都在 S3 桶 `awdpi-wechat-sync-<账号>`（eu-north-1）。扩展发布的文章在 `auto/` 留一条记录（提交编号、文章名称和时间，不含内容），不自动删除。日志不记录文章内容和密码，保留 30 天。

仓库换了所有者或名称（例如转到组织下）时，要改：`aws/template.yaml` 的 `Repository` 和 `GitHubSubject`（用 `gh api repos/<所有者>/<仓库>/actions/oidc/customization/sub` 查新的前缀），工作流里的 `SITE_URL`（网站地址变了的话）和堆栈的 `SiteUrl`，然后重新部署堆栈，并重新生成 GitHub 令牌。网站正式上线、地址改成 awdpi.org 时，也要改 `SiteUrl` 和工作流的 `SITE_URL`。
