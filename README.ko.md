# Sakkan (작감 / 作鑑)

> **IMAGENATION IS ALL YOU NEED**

[繁體中文](README.md) · [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

> **UI 언어 안내**: 현재 앱 UI는 번체 중국어(繁體中文)로 제공됩니다. 아이콘·단축키·23개 MCP 도구는 언어와 무관하며, AI 프롬프트는 한국어로 그대로 사용할 수 있습니다.

**이제 채팅창에 이미지를 던져 넣고 감으로 수정하지 마세요.**  
Sakkan은 로컬 PC에서 실행되는 무한 캔버스 리뷰 워크벤치입니다. 창작자와 여러 AI 에이전트가 같은 캔버스 앞에 서서 **작품을 직접 가리키며 소통할 수 있습니다**.

**Sakkan은 자체 이미지 생성 모델을 내장하지 않으며 특정 AI 서비스에도 종속되지 않습니다.** 오직 ‘보기·비교·레이어·표시·소통’에만 집중합니다. **에이전트에 열어 주는 외부 도구·MCP·스크립트·스킬(NovelAI, ComfyUI, Seedream, Gemini, OpenAI, Photoshop/Python 스크립트 등)이 많을수록 이 캔버스 위 AI의 능력 상한도 끝없이 높아지며**, 모든 결과물은 내장된 23개 MCP 도구를 통해 캔버스에 바로 올라옵니다.

![Sakkan 무한 캔버스: 노을 온실 원고 위 우클릭 드래그 #1 영역 선택과 AI 말풍선 피드백 및 나란히 놓인 달빛 별바다 결과물](docs/images/hero-review.webp)
*원하는 영역을 우클릭 드래그로 `#1` 지정해 그림 위에서 바로 AI에게 지시하세요. 크롭·좌표·원본 경로가 자동 전달되고 결과물이 바로 옆에 놓입니다.*

---

## 3분 만에 익히는 Sakkan

기억할 동작은 딱 세 가지입니다.

1. **소재 올려놓기**  
   이미지, `.psd`/`.psb`, 영상, SVG, HTML 웹페이지, Markdown 문서를 **캔버스에 드래그 앤 드롭**하거나 `Ctrl+V` / `⌘V`로 바로 붙여넣으세요.
2. **화면을 짚어 AI에게 말 걸기**  
   원하는 오브젝트나 영역을 **우클릭**하거나 **우클릭 드래그로 영역 선택**한 뒤 에이전트를 고르세요(외부 MCP 도구는 **다른 에이전트 연결**(`接上其他 agent`) 선택). 원고 피드백하듯 메모를 남기면 선택 영역 캡처·주석·좌표·원본 파일 경로가 자동 전달되고, 처리 결과는 같은 말풍선에 바로 돌아옵니다.
3. **그 자리에서 합성·비교·마무리**  
   - **이미지 두 장을 겹쳐 놓기만 해도** 자동으로 **라이브 레이어 패널**이 뜹니다(블렌드 모드, 클리핑 마스크, 상호 배타 바리에이션 그룹, 소프트 엣지 마스크 지우개, 무손실 네이티브 `.psd` 내보내기).
   - 버전 전환이나 **인터랙티브 A/B 슬라이더 비교 카드**로 디테일을 비교하고, 언제든 `Alt+G` 흑백 명도 확인, `Alt+H` 좌우 반전, `I` 스포이드 및 미니 컬러 스와치 카드, `Ctrl+K` / `⌘K` 캔버스·PSD 레이어 빠른 검색을 사용할 수 있습니다.

### 정해진 규칙 없는 열린 작업대

- **비주얼 리뷰와 병렬 이터레이션**: 조명이나 얼굴 수정 포인트를 동그라미로 표시하고, 여러 에이전트에게 동시에 수정안을 받아 비교 카드로 최종안을 고르세요.
- **가벼운 합성과 바리에이션 관리**: 네이티브 `.psd`를 끌어와 표정·레이어 컴프를 실시간 전환하거나, 낱개 이미지를 캔버스에서 겹쳐 합성한 뒤 `.psd`로 챙겨가세요.
- **크로스 미디어 프로토타이핑**: 일러스트, 작업 중인 로컬 HTML 페이지, 영상 정지 프레임, Markdown 노트를 한 화면에 두고 더블클릭으로 바로 상호작용하세요.
- **멀티 에이전트 매끄러운 인계**: ‘에이전트 전환 요약’으로 진행 상황과 소재를 원클릭으로 즉시 정리해 다른 에이전트에게 넘길 수 있으며, Claude Code와 pi는 터미널로 이어가기 기능도 지원합니다.

> **순정 AI를 연결했는데 왜 바로 ‘노을 → 달빛’ 이미지를 그려 주지 않나요?**  
> Sakkan은 의도적으로 이미지 생성 모델을 내장하거나 묶어 두지 않기 때문입니다. **에이전트에 열어 주는 도구가 많을수록 이 캔버스 위 AI의 능력 상한이 높아집니다.**
> - **플러그인 없이 Day-1부터 바로 사용**: 생성 도구를 연결하기 전에도 순정 에이전트로 그림 피드백과 빨간펜 화살표·영역 표시(`add_note`), 로컬 HTML/UI 프로토타입 시각 이터레이션, 레이어 정리, 인터랙티브 A/B 비교 카드 제작이 바로 가능합니다.
> - **생성·편집 도구를 붙이면 캔버스 작화 루프 완성**: 사용 중인 이미지 생성·편집 MCP 서버나 로컬 스크립트(NovelAI, ComfyUI, Seedream, Gemini, OpenAI, Photoshop/Python 등)를 에이전트에 연결하면 캔버스 위 ‘영역 선택 → 생성 → 비교’ 워크플로가 그대로 열립니다.

### 실전 워크플로 레시피 (Recipes)

- [플러그인 없이 바로 쓰는 Day-1 워크플로: HTML 시각 이터레이션 & AI 빨간펜 피드백](docs/recipes/01-day1-web-and-critique.md)
- [AI 이미지 생성·편집 도구 연결하기 (메인 비주얼 ‘노을 → 달빛’ 워크플로 재현)](docs/recipes/02-ai-image-workflow.md)
- [하이브리드 페인팅 왕복: 라이브 레이어 & 네이티브 `.psd` ↔ Photoshop / CSP](docs/recipes/03-psd-hybrid-painting.md)

### 주요 화면 미리보기

| 인터랙티브 A/B 슬라이더 비교 카드 | 겹침 라이브 레이어 × 단일 선택 바리에이션 & `.psd` 패키징 |
| --- | --- |
| ![Sakkan 캔버스 내 인터랙티브 A/B 슬라이더 비교 카드: 노을과 달빛 버전 실시간 분할 비교](docs/images/hero-compare.webp)<br>*캔버스 위에서 바로 슬라이더 이동, 마우스 추적, 부분 확대 및 `S` 키 좌우 전환이 가능합니다.* | ![Sakkan 겹침 라이브 레이어 패널: 곱하기 선화, 상호 배타 단일 선택 폴더, 레이어 컴프 및 원클릭 PSD 패키징](docs/images/hero-layers.webp)<br>*곱하기 선화, 상호 배타 단일 선택 폴더와 레이어 컴프를 실시간 전환하고 원클릭으로 `.psd` 패키징.* |

| 11×11 스포이드 확대경 & 미니 컬러 스와치 카드 | `Alt+G` 흑백 명도 확인 × Markdown 리뷰 노트 |
| --- | --- |
| ![Sakkan 11×11 픽셀 스포이드 확대경, 스와치 트레이 및 캔버스 미니 컬러 스와치 카드](docs/images/hero-tools.webp)<br>*`I` 키로 11×11 픽셀 확대경을 열어 HEX/RGB를 복사하고 캔버스 컬러 스와치 카드로 바로 붙입니다.* | ![Sakkan Alt+G 흑백 명도 확인 모드: 여러 일러스트와 Markdown 리뷰 노트를 나란히 배치한 무한 캔버스](docs/images/hero-inspect.webp)<br>*`Alt+G`로 여러 원고의 흑백 명도 밸런스를 한눈에 점검하고 Markdown 리뷰 노트와 나란히 확인.* |

---

## 지원 에이전트

- **내장 자동 감지** (Windows, macOS, Linux):
  - **Claude Code** (Anthropic CLI)
  - **Codex** (OpenAI CLI)
  - **pi** (오픈소스 터미널 코딩 에이전트)
  - **agy** (Antigravity CLI, 공식 원본 `agy acp` 인터페이스로 실행)
- **외부 에이전트**: 우클릭 메뉴의 **다른 에이전트 연결**(`接上其他 agent`)은 기본값으로 고정 진입점 **현재 캔버스 따라가기**(`跟隨目前畫布`, `/mcp/active`)를 제공합니다. **MCP JSON 복사**(`複製 MCP JSON`)를 눌러 **Antigravity(`~/.gemini/config/mcp_config.json`)**, **Cursor**, **Claude Desktop** 등 Streamable HTTP 지원 MCP 클라이언트에 **한 번만 설정하면 모든 작품에서 그대로 쓸 수 있습니다**(단일 작품 격리가 필요하면 **이 작품만**(`只限這個作品`)으로 전환 가능). 내장 `agy acp`와 외부 표준 MCP 모두 공식 지원 확장 경로입니다.

## 주요 기능

- **무한 캔버스 & 멀티미디어**
  - **이미지(PNG/JPG/WebP), PSD/PSB, 영상(MP4/WebM), SVG, 움직이는 이미지, HTML(단일 파일/폴더), Markdown(`.md`)** 드래그 및 붙여넣기
  - 버전 전환, 삭제 실행 취소, 단계별 히스토리 패널, 다중 선택(`Ctrl`/`Shift` 클릭 및 `Shift` 드래그), 그룹화·정렬, 스냅 가이드 & 도트 그리드, 커스텀 배경
  - 영상 제자리 재생 및 프레임 캡처, 로컬 샌드박스 내 HTML/Markdown 직접 조작, 캔버스 내 인터랙티브 슬라이더 **비교 카드**
- **네이티브 PSD/PSB 엔진 & 겹침 라이브 레이어**
  - `.psd`/`.psb` 네이티브 파싱(Photoshop 27종 블렌드 모드, 듀얼 마스크, 클리핑 마스크, 레이어 폴더, 상호 배타 단일 선택 바리에이션 그룹, 레이어 컴프 프리셋, 5가지 병합, 원클릭 원본 복구) 및 WebGL2 실시간 합성
  - 캔버스 위 2장 이상의 이미지가 겹치면 동일한 **겹침 레이어 패널**이 자동 표시되며 블렌드 모드·클리핑·병합·네이티브 `.psd` 패키징을 지원
- **아티스트 검수 & 리터칭 도구**
  - **흑백 명도 확인**(`Alt+G`) 및 **좌우 반전**(`Alt+H`) — 순수 뷰 전용, 원본과 좌표 불변
  - **소프트 엣지 마스크 지우개** — 비파괴 마스크가 실시간 프리뷰·캡처·PNG 내보내기·`.psd` 네이티브 마스크까지 일관 반영
  - **영역 크롭**(`자유` / `1:1` / `3:4` / `16:9` 비율로 새 이미지 카드 추출)
  - **스포이드 확대경**(`I`, 11×11 픽셀 확대, `HEX`/`RGB` 복사, 원클릭 미니 컬러 스와치 카드 붙이기)
  - **빠른 검색**(`Ctrl+K` / `⌘K`로 이미지·노트·그룹·대화·PSD 레이어 즉시 이동)
- **멀티 에이전트 협업**
  - 말풍선 내 실시간 사고/도구 호출 진행률, `/` 명령어 및 스킬 메뉴, 세션별 모델·추론 강도 선택
  - 권한·입력 요청 카드(도구 승인, 단일 선택, 텍스트/비밀번호/숫자 입력; 민감 정보 미저장)
  - 원클릭으로 즉시 인계 요약, 커스텀 이름·원형 아바타, UI 배율(50%~400%), 모든 단축키·마우스 제스처 커스터마이징

## 설치

### 방법 1: 무설치 포터블 ZIP (아티스트·비개발자 추천)

[GitHub Releases](https://github.com/1756141021/sakkan/releases)에서 사용 중인 OS용 최신 압축 파일(`Sakkan-*-win-x64.zip` / `darwin-arm64.zip` / `linux-x64.zip`)을 내려받으세요. **Node.js 22 런타임이 내장되어 있어 Git도, Node도, 터미널 명령도 필요 없습니다.**

- **Windows**: 압축을 풀고 **`sakkan.cmd`를 더블클릭**하면 브라우저가 자동으로 열리며 로그인됩니다.
- **macOS**: 압축을 풀고 **`Sakkan.command`를 더블클릭**하세요(첫 실행 시 미서명 경고가 뜨면 우클릭 → **열기**로 실행).
- **Linux**: 압축을 푼 폴더에서 `./sakkan --open`을 실행하세요.

> **설정 저장 및 업데이트**: 포터블 ZIP은 기본적으로 OS 사용자 설정 폴더에 폴더 경로를 저장하므로, 새 버전 ZIP으로 교체해도 설정이 유지됩니다. USB 등에 담아 완전히 휴대하려면 압축 해제 폴더 안에 `config.json`을 두면 로컬 설정 모드로 동작합니다.

### 방법 2: 소스에서 직접 빌드 (개발자용)

**Node.js 22.13 이상**과 **pnpm**이 필요합니다(pnpm이 없다면 `corepack enable` 실행으로 프로젝트 지정 버전을 활성화할 수 있습니다).

> **참고**: HTML 페이지와 Markdown 카드의 정적 썸네일 스냅샷은 로컬에 설치된 Chrome 또는 Edge를 사용합니다. 브라우저 엔진이 없어도 나머지 기능은 정상 동작하며, 더블클릭으로 카드를 직접 조작할 수 있습니다.

```bash
git clone https://github.com/1756141021/sakkan.git
cd sakkan/app
pnpm install
pnpm build
```

## 실행 및 초기 설정

서버는 로컬 전용 **`127.0.0.1:8800`**(메인 서비스)과 **`127.0.0.1:8801`**(HTML/Markdown 샌드박스)만 리슨합니다.

- **Windows**: 파일 탐색기에서 **`sakkan.cmd` 더블클릭**(브라우저 자동 실행 및 로그인), 또는 터미널 실행:
  ```powershell
  .\sakkan.cmd --open
  ```
- **macOS**: 포터블 ZIP에서는 **`Sakkan.command` 더블클릭**, 소스 버전이나 터미널에서는 `./sakkan --open`.
- **Linux**:
  ```bash
  ./sakkan --open
  ```

최초 실행 시(`config.json` 없음) 폴더 설정 화면(`設定資料夾`)이 열립니다:
1. **에이전트 환경 폴더**: 에이전트가 작업하며 `CLAUDE.md`, `AGENTS.md` 등 설정·스킬을 읽는 디렉터리(기존 폴더여야 하며, AI 설정 파일이 없다면 아무 작업 폴더나 선택하면 됩니다)
2. **작품 폴더**: 모든 작품이 저장되는 위치(존재하지 않으면 자동 생성)

소스 버전은 프로젝트 루트의 `config.json`에 저장되며(포터블 ZIP은 업데이트 시 설정 유지를 위해 OS 설정 폴더를 기본 사용), 모두 우측 상단 **설정 → 폴더**(`設定 → 資料夾`)에서 언제든 바꿀 수 있습니다.

### 실행 옵션

- 브라우저 자동 열기 끄기(터미널에 일회용 로그인 URL만 출력): `--open` 생략 (`.\sakkan.cmd` 또는 `./sakkan`)
- 이번 실행에만 환경 폴더 임시 지정(**`config.json`은 수정하지 않습니다**; 대상 폴더가 이미 존재해야 하며 내부에 `SakkanWorks/`가 자동 생성됩니다):
  ```bash
  ./sakkan --env /path/to/workspace --open
  ```
- 디버그 모드(요청·MCP 호출·에이전트 동작·입력 판정을 `<작품 폴더>/.sakkan/logs/debug-<yyyyMMdd-HHmmss>.log`에 기록):
  ```bash
  ./sakkan --debug --open
  ```

## 기본 단축키 및 조작

모든 단축키와 마우스 제스처는 우측 상단 **설정 → 단축키 및 마우스**(`設定 → 快捷鍵和滑鼠`, 캔버스에서 `?` 키로 바로 열 수 있음)에서 자유롭게 변경할 수 있습니다.

| 동작 | Windows / Linux | macOS |
| --- | --- | --- |
| 캔버스 이동 | 빈 공간 좌클릭 드래그, 또는 `Space` + 좌클릭 드래그 | 동일 |
| 확대 / 축소 | 휠 (`Ctrl` + `=` / `-` / `0`) | 휠 또는 핀치 (`⌘` + `=` / `-` / `0`) |
| 선택 / 이동 / 크기 조절 | 좌클릭, 드래그, 모서리 드래그 (`Shift` 자유 비율) | 동일 |
| 다중 선택 | `Ctrl` / `Shift` + 클릭, 또는 `Shift` + 드래그 영역 선택 | `⌘` / `Shift` + 클릭, 또는 `Shift` + 드래그 영역 선택 |
| 선택 후 에이전트에게 말 걸기 | 우클릭, 또는 우클릭 드래그 영역 지정 (`Ctrl` + 우클릭 추가 선택) | 보조 클릭 또는 드래그 (`⌘` + 보조 클릭 추가 선택) |
| 그룹화 / 해제 | `Ctrl+G` / `Ctrl+Shift+G` | `⌘G` / `⌘⇧G` |
| 실행 취소 / 다시 실행 | `Ctrl+Z` / `Ctrl+Shift+Z` (또는 `Ctrl+Y`) | `⌘Z` / `⌘⇧Z` |
| 삭제 | 휠 클릭, 또는 선택 후 `Delete` | 선택 후 `Delete` |
| 빠른 검색 | `Ctrl+K` | `⌘K` |
| 흑백 명도 / 좌우 반전 | `Alt+G` / `Alt+H` | `⌥G` / `⌥H` |
| 스포이드 | `I` | `I` |
| HTML / Markdown 카드 조작 | 더블클릭으로 상호작용, `Esc`로 종료 | 동일 |

## AI 에이전트용 MCP 인터페이스

내장 에이전트는 현재 작품의 MCP에 자동 연결됩니다(`agy`는 공식 원본 `agy acp` 인터페이스로 연동). 외부 에이전트(**Antigravity**, **Cursor**, **Claude Desktop** 및 Streamable HTTP 지원 MCP 클라이언트)도 한 번만 설정해 두면 모든 캔버스에서 그대로 쓸 수 있습니다:

1. 캔버스 우클릭 → **다른 에이전트 연결**(`接上其他 agent`) → 기본값 **현재 캔버스 따라가기**(`跟隨目前畫布`) 유지 → **MCP JSON 복사**(`複製 MCP JSON`) 클릭.
2. **Antigravity(`~/.gemini/config/mcp_config.json`)**, **Cursor**, **Claude Desktop**의 MCP 설정에 한 번 붙여넣으세요. 고정 주소 `http://127.0.0.1:8800/mcp/active`가 현재 열어 둔 작품을 자동으로 따라가므로 작품을 바꿔도 설정을 다시 고칠 필요가 없습니다. 연결 후 `sakkan_info`를 호출하면 전체 요약 가이드를 받을 수 있습니다.

```json
{
  "mcpServers": {
    "sakkan": {
      "url": "http://127.0.0.1:8800/mcp/active",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

> **단일 작품 격리 모드**: 외부 에이전트가 특정 캔버스 하나만 다루도록 제한하고 싶다면 같은 팝업에서 **이 작품만**(`只限這個作品`)으로 전환해 작품 전용 격리 URL과 토큰(`/mcp/works/<work_id>/agents/<agent_id>`)을 사용하세요.

전체 **23개 MCP 도구** 요약(에이전트에 생성·편집·스크립트 도구를 많이 열어 줄수록 이 캔버스 도구들과 결합해 할 수 있는 일이 넓어집니다):

| 목적 | 도구 |
| --- | --- |
| 캔버스 파악 및 이미지 확인 | `sakkan_info`, `list_canvas`, `get_item`, `view_image` (크롭·주석 포함·PSD 레이어/컴프, 원본 경로 반환) |
| 소재 배치·새 버전·비교 | `place_item` (이미지/PSD/영상/SVG/HTML/Markdown), `add_version`, `add_layer`, `create_compare_card` |
| 노트 및 시각 주석 | `add_note` (펜·타원·화살표·텍스트 주석 지원 Markdown 노트, 모든 권한에서 사용 가능) |
| PSD 및 겹침 레이어 조작 | `inspect_psd`, `edit_psd`; `update_item` (블렌드 모드/불투명도/클리핑/폴더/컴프) + `stack_canvas_images` (PNG 병합 또는 `.psd` 내보내기) |
| 캔버스 정리 | `arrange`, `update_item`, `group_items`, `ungroup`, `set_layer`, `duplicate_item`, `archive_item` |
| 피드백 및 상태 관리 | `get_feedback` (외부 연결 시 `claim: true`), `reply`, `resolve`, `set_status` |

## 작품 저장 방식

캔버스 하나가 독립된 작품 폴더 하나(예: `2026-12-01_1430_k3f9q2/`)로 자동 저장됩니다. 폴더 안에는 SQLite DB `work.db`, 썸네일 `cover.webp`, 원본 파일 `images/`, 선택 영역 캡처 `selections/`가 들어 있습니다. 백업이나 이동은 폴더째 복사하면 되며, 복사된 사본은 복사 시점부터 에이전트 기억이 자동 분기됩니다. 보관(아카이브)된 항목은 자동 삭제되지 않습니다.

## 개발

pnpm workspace 모노레포로 `shared`, `server`, `web` 3개 패키지로 구성되어 있습니다.

```bash
cd app
pnpm dev   # 프론트엔드(5173)와 백엔드(8800) 동시 실행 (루트 config.json 사용, 없으면 설정 마법사 실행)
```

기존 `config.json`을 건드리지 않고 격리 환경에서 개발하려면 터미널 두 개에서 `--env`를 넘겨 실행하세요(대상 폴더가 미리 존재해야 합니다):

```bash
# 터미널 1: 백엔드 (8800)
cd app
pnpm --filter @sakkan/shared build
pnpm --filter @sakkan/server dev -- --env /path/to/test-env

# 터미널 2: 프론트엔드 (5173)
cd app
pnpm --filter @sakkan/web dev
```

점검 명령어 (`app/` 디렉터리에서 실행):

```bash
pnpm format           # Prettier 포매팅
pnpm format:check     # 포맷 검사
pnpm -r typecheck     # 전체 패키지 타입 체크
pnpm -r build         # 전체 패키지 빌드
pnpm -r test          # 테스트 실행
```

## 기술 스택 및 라이선스

- **기술 스택**: Node.js 22.13+ + TypeScript / Fastify, `node:sqlite`, sharp, ag-psd / React, Vite, react-konva, WebGL2, Zustand
- **라이선스**: **GNU AGPL-3.0-or-later** — 자세한 내용은 [LICENSE](LICENSE) 참조 (`@anthropic-ai/claude-agent-sdk` 및 로컬 AI 에이전트 CLI에 대한 AGPL-3.0 제7조 링크 예외는 [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md) 참조)
- **소재 출처**: 기본 배경 식물 일러스트는 [florilegium](https://github.com/kevinraymond/florilegium)으로 생성되었습니다(MIT 라이선스, 전문은 `app/web/public/backgrounds/LICENSE-florilegium.txt`).
