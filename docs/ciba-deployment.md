# 「词霸」首发与增补单元部署指南

本指南供站点维护者使用，覆盖初一上 Unit 1–6 首发、后续单元或年级学期增补，以及发布验证和回滚。内容与练习规则见[词霸设计文档](superpowers/specs/2026-12-01-ciba-design.md)。

操作在维护电脑的仓库根目录执行。首发使用已入库的初一上六个单元，从已有资源和音频准备开始。后续增补只需准备本批单元的校对文件，并延续前一版的内容和录音。

## 发布目标

- SSH 目标为 `qqvps-cd`，应用目录为 `/srv/doudou-english`。默认使用本机 Git 忽略的 `deploy.config.json`。
- Nginx 通过 `/srv/doudou-english/current` 提供静态文件，站点位于 `/english-dictation/`。验证学生流程时使用可登录的账号打开[站点入口](https://162.14.122.181/english-dictation/)。
- 每次发布会重新构建和上传**完整站点**，再切换 `current`。本地构建输入必须包含要继续提供的外研社录音、已有词霸单元和录音，以及本批新增内容。上个版本保留在 `releases/`，用作备份和回滚。 [通用部署指南](deployment.md)

## 1. 确认目标并备齐已有资源

在仓库根目录运行以下命令。预演应显示 `qqvps-cd → /srv/doudou-english`。记录列表中标记 `CURRENT` 的版本 ID，供发布前对照及回滚使用。

```bash
npm run deploy -- --dry-run
npm run deploy -- --list
```

检查 `public/audio/aliyun/active-list.json`、`public/audio/aliyun/manifest.json`、`public/audio/aliyun/premium/manifest.json` 和两个清单引用的 WAV。2026-12-01 核对时，线上外研社标准和精品音频各有 161 项，已从当前版本取回本机并逐个核对哈希。之后在新工作副本发布时，可以从可核验备份恢复。当前版本也可作为只读恢复来源，下面的命令先把它复制到新的本机临时目录。

```bash
ciba_current=$(ssh -o BatchMode=yes qqvps-cd 'readlink -f -- /srv/doudou-english/current')
ciba_stage=$(mktemp -d)
case "$ciba_current" in
  /srv/doudou-english/releases/*)
    scp -r "qqvps-cd:$ciba_current/audio/aliyun" "$ciba_stage/"
    ;;
  *) printf '无法确认当前发布目录，请先核对版本列表。\n' >&2 ;;
esac
```

先核对暂存目录的内容。以下恢复命令适用于本机尚无 `public/audio/aliyun/` 的情况。已有目录时，先将其与暂存目录逐项比较，确认要保留的词表、清单版本和文件校验值，再合并缺失文件。

```bash
test -s "$ciba_stage/aliyun/active-list.json" &&
  test -s "$ciba_stage/aliyun/manifest.json" &&
  test -s "$ciba_stage/aliyun/premium/manifest.json" &&
  test ! -e public/audio/aliyun &&
  test ! -L public/audio/aliyun &&
  mkdir -p public/audio &&
  cp -a -- "$ciba_stage/aliyun" public/audio/
```

词霸首发后，同样保留上一版的单元数据与 `audio/ciba/` 全部已发布录音。若本机缺少词霸录音，可从已记录且固定的完整版本取回 `audio/ciba/`，先暂存并核对清单，再恢复到 `public/audio/ciba/`。保留上一版内容的验收依据是其目录、词条 ID 和所引用的音频文件。

## 2. 准备本批单元

1. 给本次输入指定年级学期、单元编号和教材版本。首批来源在 `~/Nutstore Files/fastpass/chuzhongjiaoyu/doudou_english/ciba/`，目标为 `grade7-term1`（初一上）及 `u01` 至 `u06`。以后给初一上增补单元时，在同一目录增加单元条目。其他年级学期使用独立 `levelId`，单元编号可在各年级学期内从 Unit 1 开始。
2. 先整理素材清单，再按印刷页码、单元、词汇序号和短语顺序转录。每单元核对词汇与短语的数量、双栏续排和来源页。印刷页 18 当前为推定，核对内容归属并记录原图文件名后，再登记单元为可发布。
3. 为每条使用教材释义作正确选项，生成并校对另外三个干扰项。确认候选项互异且只有一个合理答案。保留单词或完整词组的英文显示文本，并校对可能含缩写的朗读文本。
4. 将校对结果整理成一份单元 JSON。下面用初一上新增 Unit 7 的演示词条说明格式。用实际教材词条替换 `entries` 全部内容。`page` 为原书页码。重点短语使用 `section: "phrase"` 和 `p001` 等 ID。朗读文本与显示文本有别时添加 `spoken`。同形异音的单个英文词可以用 `phonemes` 指定 CMU 音标，例如名词 `present` 的 `P R EH1 Z AH0 N T`。可加 `sources` 保存原图文件名和推定页码标记。修订已有单元时使用原 `levelId`、单元 ID 和原有词条 ID，保留该单元所有应继续发布的条目。
5. 给「词汇」栏的每条记录填写校对后的英式 `ipa`。`text` 只写音标，页面会添加斜线。一个词条有多个释义且读音不同时，为每种读音写一项，并用 `sense` 标注对应的教材释义。音标只用于展示，录音合成仍由 `spoken` 和 `phonemes` 控制。初一上总复习会纳入同年级学期内新增单元的词汇。 [英式音标来源与许可](../public/ciba/ipa-source.txt)

```json
{
  "levelId": "grade7-term1",
  "levelLabel": "初一上",
  "id": "u07",
  "title": "Unit 7",
  "entries": [
    {
      "id": "w001",
      "section": "word",
      "english": "bamboo",
      "chinese": "竹子",
      "page": 22,
      "ipa": [{ "text": "bæmˈbuː" }],
      "distractors": ["芦苇", "柳树", "松树"]
    }
  ]
}
```

先预演，再登记实际校对文件。以下命令以仓库根目录下的 `unit-07.json` 为例，`--input` 也可接受绝对路径。

```bash
npm run ciba:import -- --input unit-07.json
npm run ciba:import -- --input unit-07.json --execute
```

预演输出年级学期、单元和词条数量。登记写入 `public/ciba/catalog.json` 和带内容修订号的单元文件。复跑同一文件得到相同的修订号。新增单元保留目录中其他条目。增补发布前比对上一版目录和词条 ID。

### 准备精品英音

按[百炼配置](aliyun-audio.md#精品英音百炼)在维护电脑的 `.env.local` 中设置 `DASHSCOPE_API_KEY` 与 `DASHSCOPE_WORKSPACE_ID`。预演显示可复用和待生成数量。资源齐备后，校验命令应输出单元数、词条数和读法数。

```bash
npm run ciba:audio
npm run ciba:audio -- --execute
npm run ciba:check
```

词霸使用 `qwen-audio-3.1-tts-flash`、`Luna_v3.1`、语速 `1`，输出 24 kHz WAV。百炼的精品英文音色表将 Luna 标为英式女声。`ciba:audio` 在 `public/audio/ciba/` 复用有效录音，匹配时取用外研社同配置 WAV，再合成剩余读法。失败时已通过写入校验的文件留在本机，重跑继续补齐。源码扫描图、凭证和生成中间文件保存在维护环境。外研社使用自己的录音目录和 `active-list.json`。 [百炼官方音色表与试听](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list)

## 3. 本地构建与放行

依次执行以下检查。`npm run deploy` 会再次构建，并在上传前核验构建产物中词霸目录的全部词条与录音。检查期间串行运行生成、构建、测试和部署，保持已经验收的输入一致。

```bash
npm run format:check
npm test
npm run build
npm run ciba:check -- --root dist
npm run test:deploy
npm run test:deploy:python
```

发布前检查以下条件。

| 检查点     | 通过条件                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 词霸数据   | `dist/ciba/` 中年级学期、单元和全部词条引用有效，四个选项恰有一个正确项。                                                                 |
| 词霸录音   | `dist/audio/ciba/` 覆盖全部发布词条，清单和实际 WAV 一致。抽查 `present` 的两个读法使用各自录音，含缩写的短语能够完整播放。               |
| 增量兼容   | 上一版已有单元及词条 ID 在本版保留；旧录音引用可以解析；新词从陌生组开始。                                                                |
| 外研社兼容 | `dist/audio/aliyun/` 包含验证过的现有发布词表、标准及精品音频。进入外研社并验证原有练习与存储。                                           |
| 每日练习   | 在子路径上走通「选择词表 → 年级学期 → 单元 → 每日练习」。每条先完整播放三遍，再显示英译汉选项。刷新恢复当日题目，重复提交的结果只计一次。 |

## 4. 发布后验证

使用第 1 步确认的目标，执行 `npm run deploy`。收到 `CURRENT <版本ID>` 后，用 `npm run deploy -- --list` 核实当前版本与输出一致。若上传过程中 SSH 断线，先列出远端版本确认实际 `CURRENT`，再决定是否重试。

在 iPad Safari 登录站点后验证以下路径。

1. 进入「词霸」，选择对应年级学期，确认本批单元和已有单元都可访问。抽查首尾各一个单元的词汇与重点短语。
2. 使用一个独立测试浏览器记录，在本批单元首次开始练习。陌生组足够时应抽 5 项。验证首项确实播放三遍，第三遍结束后才显示题目。提交后看正误与释义，再点「下一词」。刷新后确认已作答记录与剩余题目能恢复。
3. 返回首页进入外研社，抽查原有词表、旧错词与 `Luna_v3.1` 播放。增补发布时，用已有测试记录的浏览器打开一个旧单元，确认既有进度仍可恢复。

未登录访问时，Nginx 会跳到登录页。2026-12-01 从外部核验该入口为 HTTPS 302。静态文件发布结果与登录后的练习验证应分别确认。

## 5. 回滚

发现入口、数据或音频在发布后不可用时，用 `npm run deploy -- --list` 确认上个版本仍为 `READY`。将下例的 `PREVIOUS_VERSION` 替换为发布前记录的版本 ID，先预演并核对目标与版本，再切换。

```bash
npm run deploy -- --rollback PREVIOUS_VERSION --dry-run
npm run deploy -- --rollback PREVIOUS_VERSION
npm run deploy -- --list
```

回滚后刷新已打开的页面，重新检查词表选择、上一版可用单元和外研社音频。单元以切换后的目录为准，学生的本地题目进度由原浏览器保存。首发回滚后，词霸的本地进度可在再次发布支持词霸的兼容版本时恢复。增补回滚后，旧单元继续使用，新增单元的学习记录保留到对应单元再次上线。

## 本地发布演练

在隔离目录使用 Unit 1、Unit 2 各 6 个已有 Luna 录音的词条，依次执行单元导入、音频复用、构建、模拟 SSH 发布和回滚。通过 `/english-dictation/` 实际播放并提交 Unit 1 首题。增补后 Unit 2 可见，Unit 1 继续第 2 题，浏览器里原来的题序和答案一致，外研社三个清单的文件内容一致。回滚后单元恢复到上一版，原来的浏览器学习记录可继续读取。

这次演练覆盖已有录音的增量部署链路。初一上六个完整单元的生产首发仍需补齐精品录音，并按第 4 步验收。

## 服务端练习进度

词霸当前使用服务端身份 `doudou`。现有站点登录门禁保护静态页面和练习 API，所有已通过门禁的浏览器共用这一身份。题目、答案和熟练度由 API 写入 SQLite。数据库 `/var/lib/doudou-ciba/practice.sqlite` 位于静态发布目录之外。

### 维护环境

在两个终端分别启动 `npm run ciba:serve` 和 `npm run dev`。默认 API 监听 `127.0.0.1:18769`，Vite 代理 `/api/ciba/`，数据库写入 Git 忽略的 `.data/ciba.sqlite`。测试或临时运行可设置 `CIBA_DB`、`CIBA_CONTENT_ROOT` 和 `CIBA_PORT`。使用不同的数据库文件隔离验证数据。

### 首次安装或更新 API

1. 将通过发布方校验的 Linux x64 Node 22 运行时安装为 `/opt/doudou-ciba/node`。首发使用经 SHA-256 校验的 `v22.23.5`，无需安装 npm 依赖。 [Node.js 发布文件](https://nodejs.org/dist/v22.23.5/)
2. 将 `scripts/ciba-server.mjs` 和 `src/audio.js`、`src/ciba-data.js`、`src/ciba-practice.js`、`src/ciba-session.js` 按原目录放入 `/opt/doudou-ciba/releases/<API版本>/`，在同级放置内容为 `{"type":"module"}` 的 `package.json`。完整准备并核验后，将 `/opt/doudou-ciba/current` 指向该版本。保持运行时及应用代码由 root 管理。
3. 安装仓库中的 systemd 配置，执行 `sudo systemctl daemon-reload` 和 `sudo systemctl enable --now doudou-ciba.service`。更新 API 代码后执行 `sudo systemctl restart doudou-ciba.service`。核对本机状态和监听地址。 [systemd 服务文件](../deploy/doudou-ciba.service)
4. 将 Nginx 片段安装到 `/etc/nginx/snippets/ciba-api.conf`，在现有 `doudou-english` 的 HTTPS `server` 内加入 `include /etc/nginx/snippets/ciba-api.conf;`。变更前备份原配置，执行 `sudo nginx -t` 通过后才 reload。确认未登录的 API 请求仍跳转登录。 [Nginx 片段](../deploy/ciba-api.nginx.conf)
5. 按上文发布静态内容，再核对 API 的 `contentRelease` 与 `CURRENT` 一致。以后只增补词表或音频时按原步骤发布静态内容，API 随 `current` 读取题库。

首次发布看句填空时先完成 API 更新。新增单元的填空题写入 `public/ciba/<年级学期>/<单元>.cloze.json`，在目录对应单元上设置 `"cloze": true`。题目用 `wordId` 对应单元词条，题干只放一个 `___`。改编题填写来源和题号。运行 `npm run ciba:check` 核对目录及题库，再使用隔离数据库验证提交前后的页面反馈和续练。

```bash
ssh qqvps-cd 'systemctl is-active doudou-ciba.service && curl -fsS http://127.0.0.1:18769/api/ciba/status'
npm run deploy -- --list
```

### 验证与备份

用另一个浏览器打开同一个单元，确认题序与作答位置一致。用隔离数据库进行运维测试，避免给学生留下试验题和成绩。

数据库备份使用 SQLite 的一致性备份接口，例如用系统 Python 的 `sqlite3.Connection.backup()` 读原库并写入专用备份文件。主库使用 WAL，备份应包含已提交状态。应用及静态内容回滚使用各自的前一发布版本，保留数据库。回滚到支持服务端保存以前的纯静态版本时，该页面只能读取浏览器旧记录。恢复支持服务端保存的版本后可继续读取原服务器数据。

发布「清空本单元背单词记录」时先更新 API，再发布页面。在隔离数据库中验证单元范围和旧页面重新进入练习。首次清空后，API 的回滚目标须支持单元最低有效批次号。早期 API 会重新分配已作废的批次号。需要回滚页面时，可以保留新 API，单独切换静态版本。

### 首发记录

- `qqvps-cd` 的 API 版本为 `api-20261201T065732Z-dbcb87f9`，静态版本为 `20261201T065817697Z-3f7be63e`。`doudou-ciba.service` 已启用并监听 `127.0.0.1:18769`，API 报告的 `contentRelease` 与静态版本一致。上一静态版本 `20261201T054000372Z-6f03a40d` 是浏览器保存版本。
- 线上 HTTPS 的未登录 API 读取和写入均返回登录跳转。服务器以实际发布的词库和独立 SQLite 验证了 20 题总复习、判分、重启续练和下一批。发布核验未向正式用户写入试验题或成绩。
- 使用生产构建、真实音频、Chromium 与桌面 WebKit 验证跨浏览器续练、服务重启和换批。实体 iPad 登录后的练习留待实机验收。

### 移除旧浏览器进度导入

API `api-20261201T070433Z-afa18ed3` 和静态版本 `20261201T070655361Z-c2d95b56` 已发布。旧导入接口返回 404，SQLite 文件跨发布保持同一文件。以带旧浏览器记录的 Chromium 和独立 WebKit 验证，两边均从服务器读取相同批次，并在答题和重启后恢复进度。
