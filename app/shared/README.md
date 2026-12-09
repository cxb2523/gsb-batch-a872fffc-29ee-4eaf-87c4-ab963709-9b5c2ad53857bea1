# @sakkan/shared

前後端皆從 `@sakkan/shared` 匯入。`index.ts` 是公開入口；不需從 `dist/` 或各個 schema 檔案直接匯入。

| 功能 | 定義位置 | 使用方式 |
| --- | --- | --- |
| 埠號、縮圖尺寸、角色及種類 | `constants.ts` | 前後端及 Vite 設定共用 |
| 作品、清單、原檔、agent、session | `schemas/work.ts` | `workSchema`（`Work`）、`workSummarySchema`（`WorkSummary`）、`fileSchema`（`FileRecord`）、`agentSchema`（`Agent`）、`sessionSchema`（`Session`） |
| 作品資料夾名稱 | `work-folder-name.ts` | 伺服器與前端 mock 使用 `workFolderName(created, id)`，以建立時間及作品代號產生資料夾名稱 |
| 物件、版本、來源關係、圖層及標註 | `schemas/item.ts`、`schemas/stroke.ts` | `itemSchema`、`versionSchema`、`lineageSchema`、`imageLayerSchema`、`strokeDataSchema`（`StrokeData`） |
| 對話、訊息、選區、歷史 | `schemas/discussion.ts`、`schemas/history.ts` | `threadSchema`、`threadSummarySchema`（`ThreadSummary`）、`messageSchema`、`selectionSchema`、`historyEntrySchema` |
| 權限詢問 | `schemas/permission.ts` | `permissionRequestSchema`（`PermissionRequest`）驗證詢問的選項、狀態和答案 |
| SSE 與資料表 events | `events.ts` | `eventSchema` 驗證作品事件 `{seq,type,payload}`；`eventRowSchema` 驗證解碼後的儲存資料；`workSummaryEventSchema` 驗證全域作品摘要事件 |
| REST | `rest/index.ts`；依功能拆至 `works.ts`、`canvas.ts`、`media.ts`、`discussion.ts`、`agents.ts` | `rest.<名稱>` 提供 `method`、含 `/api` 的 `path`、`auth`、`request`、`response`；型別使用 `RequestOf<'patchItem'>` 等 |

REST 請求 schema 驗證 `{params, query, headers, body}` 中該路由使用的部分。路由從框架請求中只取契約宣告的欄位；例如只從 HTTP 標頭取 `last-event-id`。錯誤的 `rev` 回 `rest.patchItem.errors[409]`（`{latest: Item}`）。路徑和查詢中的整數可傳字串；解析後為數字。

`listWorks` 預設列出未封存作品，傳 `{query: {archived: '1'}}` 只列封存作品；每列比 `Work` 多 `unread_count`、`busy`、`asking` 和 `has_cover`。`createWork` 的 `body` 可傳 `{}`、指定 `title` 或用 `copy_settings_from` 複製另一作品的 agent 設定和背景（含獨立圖檔，不含 session）。`patchWork` 至少要給 `title`、`background_json` 或 `viewport_json`（`null` 或 `{x, y, scale}`，`scale` 範圍 0.1～4）。改名只更新資料庫裡的 `title`，不搬資料夾，agent 忙碌時也可以改名；改名、`archiveWork`、`restoreWork` 會送 `work.updated`，payload 是 `Work`。變更背景也送 `work.updated`，不寫 history；儲存視窗位置不送事件。`background_json` 是 `{kind:'garden'}`（預設）、`{kind:'none'}` 或 `{kind:'image',sha,brightness,blur}`，三種背景都帶 `grid`（深淺 0～1，預設 0.5）和 `pattern`（`BACKGROUND_PATTERNS`：`dots`、`lines`、`major`、`cross`、`iso`、`diag`、`paper`，預設 `dots`）；讀取舊資料時自動補上預設值，上傳新背景圖沿用既有圖案和深淺。`putBackground` 以 PUT `/api/works/:id/background` 送圖片二進位，回傳 `Work`，亮度預設 0.45（0.2～1），模糊預設 0（0～24px）。`revealWork` 開啟作品資料夾，回 `{ok: true}`。

物件路徑 `/api/works/:id/items/:item_id` 中，`id` 是作品，`item_id` 是物件。`patchItem`（PATCH）可傳 `{rev, current_version_id}` 切換版本；`archiveItem`（DELETE）封存，`restoreItem`（POST 到 `/restore`）還原。同一物件的 `/versions` 用 GET（`listVersions`）取得按 `num` 遞增的 `Version[]`，用 POST（`createVersion`）新增版本。`getThread` 和 `patchThread` 則在 `/api/works/:id/threads/:thread_id` 讀取、修改指定作品的對話。

`kind: 'stroke'` 的 `data_json` 以 `strokeDataSchema` 驗證：`tool` 可為 `pen`、`ellipse`、`arrow`、`text`，`color` 為非空字串，`width` 為正數，`points` 是依序排列的 x、y 座標對，各值介於 0 和 1（含）之間。`tool: 'text'` 必填非空 `text`，另可傳 `font_size`（原圖像素字級除以原圖高度，省略時為 14px）、`background`（`#rrggbb` 或 `null`，預設無底色）。其他工具不接受這些文字欄位。`patchItem` 不帶 `kind`，伺服器須用儲存的物件種類檢查更新後的資料。

`createAgent`（POST `/api/works/:id/agents`）以 `{kind, name}` 建立 agent；`patchAgent`（PATCH `/api/works/:id/agents/:agent_id`）至少送 `name` 或 `permission` 其中一項。兩者回傳 `Agent`，異動會送 `agent.updated`（payload 為 `Agent`）。`getAgentModels`（GET 至同一 agent 的 `/models`）回傳 `{models: [{id, name, detail?, efforts}], current?: {model, effort}}`，模型和檔位跟 agent 要。`createSession`（POST 至同一 agent 的 `/sessions`）可帶 `model`、`effort`，也可省略 body。`patchSessionModel`（PATCH `/api/works/:id/sessions/:session_id/model`）以 `{model, effort}` 更新選擇。兩欄為 `null` 時沿用 agent 預設；兩個寫入接口回傳 `Session`，並以 `session.updated` 發布異動。

`SAKKAN_AUTHOR`（`constants.ts`）是系統回覆的作者名稱。升級前排隊中的使用者留言會標為 `skipped`；當它是串中的最後一則時，串的 `state` 也是 `skipped`，氣泡只顯示頭像。

權限詢問的 `options_json` 是 `{id,label,role}[]`；`choice` 在回答後記錄選項 ID。`getWork.permissions` 是作品內待回答的詢問，`getThread.permissions` 是該 session 的全部詢問。`permission.created`、`permission.updated` 都送整列 `PermissionRequest`，隨後送 `thread.updated`；session 只要有待回答的詢問，串摘要的 `state` 就是 `asking`。`answerPermission`（POST `/api/works/:id/permissions/:request_id`）送 `{option_id}` 並回傳更新後的列。詢問已結束回 409、選項不存在回 400。

`globalEvents`（GET `/api/events`）和單一作品的 SSE 一樣使用登入 cookie 及 Origin 檢查。它不重播舊事件；作品的 `busy`、`unread_count` 或 `asking` 改變時送 `work.summary`，`data` 為 `{type:'work.summary', payload: WorkSummary}`，不帶序號。同作品 200ms 內的改變合併，斷線重連後應重抓作品清單。

`agentReply`（POST `/api/agent/works/:id/threads/:thread_id/replies`）要有 `text`，代 subagent 回覆時可附 `author`，回傳 `Message`。路由的 `auth` 欄位供伺服器選擇驗證方式：`/api/agent/` 下的端點為 `bearer`，只認 `Authorization: Bearer <token>`；其他端點為 `cookie`。

`rest/agents.ts` 定義終端交接。`handoff` 接受 `{params: {id,session_id}}`，回傳 `{command}`；這個 session 仍在處理留言時回 409。這一輪結束後可立即交接，伺服器會等自己的 agent 程序關閉才回指令。等候超過 10 秒回 503，不切換到終端，可稍後重試。`session.updated` 的 `writer_mode` 是 `managed`（畫布正在執行一輪）、`attached`（終端使用或等待貼上）或 `idle`。`claudeStop` 和 `piSettled` 接收終端這一輪的結果，回下一批畫布留言；`piHeartbeat` 收每 10 秒的心跳。

`putCover` 送原始 PNG 位元組（`body: Uint8Array`），回 `{ok: true}`；`getCover` 取回 WebP 位元組。`getBlob`、`getThumb` 的 `params` 都要帶作品 `id` 及原檔 `sha`，縮圖另帶 `size`；`fileSchema.rel_path` 的值相對於作品資料夾，新原檔以 `/` 分隔，讀取時也支援舊作品的 `\`。

表欄位使用 snake_case；`*_json` 在共用介面中是解碼後的 JSON，布林欄位使用 `boolean`。`getWork` 回傳活躍物件的畫布欄位與 `current_version` 摘要，不包含原圖。快照的 `threads: ThreadSummary[]` 每串比 `Thread` 多 `last_user_message_at`（最後一則使用者留言的時間）、`agent_id`、`last_message`（`role`、前 80 個 Unicode 字元的 `text`、`created_at`）和 `state`。`thread.updated` 事件帶相同的串摘要。狀態值：`waiting` 表示最近的使用者留言排隊中，`working` 表示處理中，`replied` 表示最後一則是 agent 的回覆。上傳的檔案／剪貼簿圖片在 multipart 解碼後以 `Uint8Array` 驗證；URL 只接受 HTTP(S)。`createMessage.body.client_key` 是前端為這次送出產生的 ULID，同作品重送相同 key 回傳同一則留言。每個選區都要給 `world_rect_json`、PNG data URL `screenshot`、截圖時的 `images: {item_id,version_id}[]`。整張圖用 `kind: 'element'` 並填 `item_id`；畫區用 `kind: 'area'`，屬於某張圖片時傳它的 `item_id`（伺服器驗證旋轉後有交集、計算比例範圍，只回該圖的原檔地址），畫布區域省略 `item_id`；空白處留言用 `selections: []`。`version_id`、`norm_rect_json`、`image_refs_json` 由伺服器計算，只能從回應取得；伺服器驗證每組圖片與版本的歸屬，`item_title` 和 `version_num` 供對話顯示歷史標籤，`screenshot_blob` 是重新編碼後的 PNG 的 SHA-256。`selection-geometry.ts` 提供共用的旋轉矩形相交判斷 `intersection` 和物件名稱 `titleOf`；`constants.ts` 提供 `DEFAULT_SESSION_TITLE`。下載的回應驗證二進位內容，SSE 回應逐個事件驗證。

`createMessage.body.anchor_item_id` 可指定錨點所在的物件。`Thread` 和 `ThreadSummary` 用 `anchor_item_id`、`anchor_u`、`anchor_v` 表示所掛物件與相對位置：物件左上角是原點，寬高各為 1，相對座標可超出 0～1；沒有掛物件時三欄為 `null`。`worldToItem` 和 `itemToWorld` 負責換算。物件移動、縮放或旋轉時，伺服器更新 `anchor_x/anchor_y` 並送 `thread.updated`。`getThread.archived_items` 只回該串選區引用的已封存物件 `id/x/y/w/h/rotation`，供網頁將選區框畫在最後位置。

`getWork.layers` 帶各版本未封存的 `ImageLayer`，`items[].current_version.created_by` 是底圖作者。`layerChangesSchema` 限定可修改的欄位，`visibleLayers` 挑出實際顯示的圖層，`compositeParts` 在合成時留下當時的圖層資料。`patchLayer` 和 `archiveLayer` 用 `{id,layer_id}`，`layer.created/updated/archived/restored` 事件帶整列。`composeLayers` 用 `{id,item_id}`，回傳合成後的 `Version`；來源底圖在 `lineage` 記 `edit_from`，使用的圖層及當時的順序、透明度在 `gen_meta_json.composite`。原圖固定顯示、透明度 100%。

`putPresence`、`markSeen` 都送 `{item_ids}`。前者回報妹妹正在操作的物件，後者清掉物件及快照的 `new_by`／`new_at`，不改 `rev`。`getSettings` 和 `patchSettings` 讀寫環境的 `{new_mark: 'click' | 'seen'}`，預設 `click`。agent 頭像和標記使用 `AGENT_COLORS[agent.kind]`；計算物件的排序鍵使用 `between(low?, high?)`。

`listHistory` 的 `query` 可帶 `before`（上一頁最後一步的 id）及 `limit`（1～100，預設 50），回傳由新到舊的 `HistoryStep[]`。`undo`／`redo` 只處理 `user`；`revert`／`reapply` 用 `params: {id,history_id}` 指定步驟。衝突回 409，`reason` 是中文原因，`conflict_id` 指向後來改到同一物件的步驟。`history.updated` 帶更新後的 `HistoryStep`。`agent.status` 帶 `{agent_id,state:'working'|'idle',text?}`；作品清單的 `busy` 也包含有寫入者的 session。

影片版本的 `media_json` 是 `{duration_sec: number | null}`（`media.ts`）；`null` 表示檔頭沒有可用的片長，仍可上傳、播放。

從 `app/` 執行 `pnpm dev` 或 `pnpm build` 會先編譯 shared。型別檢查和 shared 自己的測試讀原始碼；改過契約後先執行 `pnpm --filter @sakkan/shared build`，再執行 `pnpm -r test`，讓 server 和 web 測到更新後的執行檔。
