import type { ChangelogEntry } from "./changelog.js";

export const koEntries: ChangelogEntry[] = [
  {
    version: "0.0.5",
    highlights: [
      "새 대화는 기본적으로 목표 모드를 사용하며 실행 완료·중지·제거 후에도 목표 모드를 유지하고 최종 요약을 접힌 단계 밖에 바로 표시하며, 하단 상태 표시줄은 개입이 필요할 때만 나타납니다. 임시 세션 및 프로젝트 외부 폴더 링크도 시스템 파일 관리자에서 바로 열기·위치 표시·경로 복사가 가능합니다.",
      "Computer Use 데스크톱 제어를 업그레이드하여 앱 실행, Set-of-Marks 오버레이, HiDPI 좌표 매핑, Windows 권한 상승 안내, Windows·macOS 자연스러운 곡선 마우스 이동, macOS Chrome/Electron 웹 접근성 및 화면 캡처 진단을 지원합니다.",
    ],
  },
  {
    version: "0.0.4",
    highlights: [
      "채팅 영역 어디에나 파일을 끌어다 놓을 수 있으며, 대용량 Markdown 미리보기에서 인라인 이미지를 자동 렌더링하고 파일 관리자 프로젝트 검색 및 20 MiB 미리보기를 지원합니다.",
      "OpenCode 테마를 기본 포함하고 사이드바와 추론 단계 슬라이더 모션을 다듬었으며, StarAI Claude 그룹 기본값은 medium으로, 새 작업은 현재 세션 프로젝트에 생성됩니다.",
    ],
  },
  {
    version: "0.0.3",
    highlights: [
      "대화에서 무료로 웹을 검색하고 공개 웹페이지의 본문을 읽을 수 있습니다. 별도의 검색 API 키는 필요하지 않습니다.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "새 대화는 최근 대화의 그룹과 모델을 사용합니다. 입력창에서 프로젝트를 전환할 수 있습니다.",
      "로컬 메모리는 기본으로 켜집니다. AI가 메모리를 쓰려면 별도 권한이 필요하며 기존 설정은 유지됩니다.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "StarAI에 로그인하면 서비스와 요금 그룹별로 모델을 선택할 수 있습니다. 새 대화는 기본적으로 완전 자동 모드를 사용합니다.",
    ],
  },
];
