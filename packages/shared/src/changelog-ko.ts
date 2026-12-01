import type { ChangelogEntry } from "./changelog.js";

export const koEntries: ChangelogEntry[] = [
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
