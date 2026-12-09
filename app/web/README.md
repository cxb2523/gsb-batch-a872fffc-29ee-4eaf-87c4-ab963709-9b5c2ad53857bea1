# Sakkan 畫布

在 `app/` 執行 `pnpm dev`，依後端啟動提示進入作品。正式模式使用同來源的 `/api`，所有請求與 SSE 事件皆使用 `@sakkan/shared` 的契約。

| 功能 | 入口 | 責任 |
| --- | --- | --- |
| REST、原圖及縮圖網址、SSE | `src/api/client.ts` | 驗證請求與回應、串流重連與 seq 補送；只在 `VITE_CANVAS_MOCK=1` 載入記憶體 mock |
| 作品與畫布資料 | `src/api/workspace.ts` | 切換作品、儲存視窗、封面、復原、重做、處理快照與即時更新 |
| 畫布操作 | `src/canvas/Canvas.tsx`、`pointer.ts` | 視窗裁切、平移縮放；`useContextGesture` 統一處理右鍵、加選及 Alt／Option 左鍵畫區；按圖片旋轉後的實際交集分區、排序並編號，框不到圖時保留畫布區域 |
| 畫布快捷鍵 | `src/canvas/shortcuts.ts`、`src/main.tsx` | 選取後按 Delete 或 Backspace 封存；macOS 按 ⌘Z 復原、⌘⇧Z 重做，Windows 和 Linux 按 Ctrl+Z、Ctrl+Shift+Z。輸入文字時沿用原生編輯操作 |
| 留言與對話 | `src/comments/Composer.tsx`、`AgentMenu.tsx`、`Bubble.tsx`、`Thread.tsx` | 在右鍵或畫區放開處選 agent 和 session，接著在該處留言；單一選擇、加選與叫回草稿時直接打開留言框。`state.ts` 按作品保留未送留言，`replyDraft.ts` 按 session 保留未送回覆，重新整理後清空。可拖動氣泡、回覆和標記已讀。`PanelHandle.tsx` 共用留言框與對話卡的把手；`ThreadList.tsx` 在雙擊空白處時列出串摘要，點一列讓氣泡移到中央並開啟對話；`ThreadFrame.tsx` 依 session 記住拖開的對話卡位置；`src/api/commentEvents.ts` 套用即時事件 |
| 模型與思考強度 | `src/comments/ModelPicker.tsx`、`useModelMenuPosition.ts`、`modelChoice.ts` | 模型標籤顯示 agent 回傳的名稱。既有選擇在首次顯示時補查名稱，開選單時向目前 agent 讀模型和檔位。選單錨在標籤旁，依視窗空間翻向上方或往左移。既有 session 直接儲存，新 session 的草稿在送出時才帶上選擇。 |
| 畫布媒體 | `src/canvas/media/` | 各媒體模組共用顯示和取格介面；雙擊影片播放或暫停，雙擊網頁進入沙盒，Esc 離開。編輯區的「定格成圖」將這一格存成旁邊的新物件。可拖進或貼上 MP4、WebM、SVG 和單一 HTML 檔。 |
| 選區截圖 | `src/comments/capture.tsx` | 離屏 Konva Stage 和畫布共用 `TileNode`；取用目前媒體畫面和影片時間／動圖格數，逐區匯出 PNG，不含背景和選取工具 |
| 編輯區 | `src/canvas/Editor.tsx` | 以 rev 更新物件順序、版本、位置與大小 |
| 圖片內部圖層 | `src/canvas/LayerPanel.tsx`、`TileContent.tsx` | 選取有候選圖層的圖片，在游標旁開關、調透明度、排序、刪除和合成；畫布、封面與留言截圖使用目前版本的可見圖層。 |
| 圖片標註 | `src/canvas/pen/` | `Brushes` 設定工具、顏色、粗細、文字底色、字級與各作品的顯示偏好；`usePenGesture` 建立圖片子物件；`Strokes` 在畫布和留言截圖使用相同的圖片比例座標 |
| Agent 改動和歷史 | `src/ui/HistoryMenu.tsx`、`src/api/agentView.ts`、`src/canvas/usePresence.ts` | 歷史按人與步驟復原／重做；衝突時指出後來的步驟。選取、手勢、畫筆、留言選區的物件 id 有變動時和每兩秒回報。 |
| Agent 備註與「新」字 | `src/canvas/AgentNote.tsx`、`AgentBadge.tsx`、`src/ui/NewMarkSettings.tsx` | 作品眼睛開關同時影響畫布與留言截圖；在作品清單的設定選擇點選清除，或在前景停留 1.5 秒清除。 |
| 背景 | `src/canvas/Backdrop.tsx`、`src/ui/BackgroundMenu.tsx`、`src/api/background.ts` | 固定背景、三種預覽、選圖、亮度、模糊、七種圖案和深淺滑桿；`gridStyle.ts` 為畫布和縮圖產生同樣的圖案，圖案點選後立即儲存，滑桿放開 400ms 後儲存，切換或新建作品前先存回 |
| 作品清單和共用介面 | `src/ui/Works.tsx`、`components.tsx`、`tokens.css` | 切換／搜尋／封存作品；圖示按鈕、面板、膠囊、提示與設計變數 |

## 手動操作 mock

若要手動操作 mock，在 Git Bash 從 `app/web/` 執行 `VITE_CANVAS_MOCK=1 pnpm dev`，開啟 `http://127.0.0.1:5173/`。`?fixture=agent` 提供帶「新」字和兩個候選圖層的圖片、備註、標記及混合作者歷史，可試逐步復原和衝突提示。`?fixture=six` 提供六幅色稿和兩個版本，`?fixture=threads` 額外展示排隊中、處理中及有未讀回覆三種氣泡；`?fixture=500` 提供 500 個物件和 20 個氣泡。`?fixture=pen` 提供一張可畫標註的原尺寸色稿，`?fixture=ink200` 在同一張圖上放 200 筆自由畫。選中圖片後，在編輯區點工具即可用左鍵畫；文字點一下輸入、Enter 確定，Esc 或再點工具離開。右鍵點筆畫可以改色、改粗細或刪除。送出 mock 留言後會收到模擬的取件與回覆事件。mock 在重新整理時重設；`?fixture=models` 提供一個 pi session 和 48 個模型，可在畫布右側或右下角按右鍵，試長模型名稱的截斷及選單的翻向、捲動。正式模式忽略這些查詢參數。
