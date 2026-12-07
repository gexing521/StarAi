import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { Sidebar } from "../../src/components/Sidebar";
import { useAppStore } from "../../src/stores/app-store";
import "../../src/styles/globals.css";

async function renderSidebar() {
  await i18n.use(initReactI18next).init({ lng: "en", resources: {en:{translation:{}}} });
  const session = (id: string, date: string, projectPath = "/p") => ({id,title:id,createdAt:date,updatedAt:date,projectPath});
  const original = [session("old", "2026-01-01"),session("new", "2026-01-02"),session("q", "2026-01-01", "/q")];
  const added = localStorage.getItem("fixture-added") === "yes";
  useAppStore.setState({
    ready: true, page: "chat",
    sessions: added ? [...original,session("newest", "2026-01-03")] : original,
    openProjectPaths: added ? ["/new-project", "/p", "/q"] : ["/p","/q"],
    prefetchSession: async () => {},
    selectSession: async () => {},
  });
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<div className="app-shell"><div className="app-shell-body"><Sidebar sidebarWidth={280} sidebarToggleShortcut="" onToggleSidebar={() => {}} onNewTask={() => {}} onWidthChange={() => {}} onWidthCommit={() => {}} onResizeCollapse={() => {}} /></div></div>));
  return {
    activity() {
      useAppStore.setState(state => ({
        sessions: [...state.sessions].reverse().map(row => ({...row,title: row.id+" changed",updatedAt:row.id==="old"?"2030-01-01":row.updatedAt})),
        openProjectPaths:[...state.openProjectPaths].reverse(), activeSessionId:"old",
      }));
    },
    add() {
      localStorage.setItem("fixture-added","yes");
      useAppStore.setState(state => ({sessions:[...state.sessions,session("newest","2026-01-03")],openProjectPaths:["/new-project",...state.openProjectPaths]}));
    },
    dragSession(source: string, target: string) {
      const sourceRow=document.querySelector(`[data-sidebar-project-group="/p"] [data-sidebar-session-row="${source}"]`)!;
      const targetRow=document.querySelector(`[data-sidebar-project-group="/p"] [data-sidebar-session-row="${target}"]`)!;
      const dataTransfer=new DataTransfer();
      sourceRow.dispatchEvent(new DragEvent("dragstart",{bubbles:true,dataTransfer}));
      const rect=targetRow.getBoundingClientRect();
      targetRow.dispatchEvent(new DragEvent("dragover",{bubbles:true,cancelable:true,dataTransfer,clientY:rect.top+1}));
      targetRow.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer,clientY:rect.top+1}));
      sourceRow.dispatchEvent(new DragEvent("dragend",{bubbles:true,dataTransfer}));
    },
    dragProject(source: string,target: string) {
      const sourceRow=document.querySelector(`[data-sidebar-project-group="${source}"] [data-action="toggle-project-collapse"]`)!;
      const targetRow=document.querySelector(`[data-sidebar-project-group="${target}"]`)!;
      const a=sourceRow.getBoundingClientRect();
      sourceRow.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"mouse",button:0,clientX:a.left+30,clientY:a.top+10}));
      const b=targetRow.getBoundingClientRect();
      window.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerType:"mouse",clientX:b.left+30,clientY:b.top+5}));
      window.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,pointerType:"mouse",clientX:b.left+30,clientY:b.top+5}));
    },
  };
}
Object.assign(window,{sidebarProbe:renderSidebar()});
