"use client";

import { useEffect, useState } from "react";
import Sidebar from "./Sidebar";
import Topbar from "./Topbar";
import Tabbar from "./Tabbar";
import StoreProvider from "./StoreProvider";

export default function Shell({ children }: { children: React.ReactNode }) {
  /* 手机端默认收起、电脑端默认展开；两边都支持“点别处收起” */
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState(true);
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const apply = () => setIsDesktop(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  const toggle = () => (window.matchMedia("(min-width: 768px)").matches ? setDesktopOpen((v) => !v) : setMobileOpen((v) => !v));
  const closeAll = () => { setMobileOpen(false); setDesktopOpen(false); };
  /* 只在当前视口真正展开侧边栏时监听。手机上 desktopOpen 的初始值不能把监听打开。 */
  const sidebarVisible = isDesktop ? desktopOpen : mobileOpen;

  /* 用 click 而不是 mousedown：mousedown 里收起侧边栏会先把主区域挪走，随后的 click 落空，登录按钮要点好几次。 */
  useEffect(() => {
    if (!sidebarVisible) return;
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (el.closest("aside")) return;
      if (el.closest('[data-menu-btn="1"]')) return;
      if (el.closest("[data-auth-dialog]")) return;
      closeAll();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeAll(); };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [sidebarVisible]);

  /* 手机端抽屉打开时锁住背景滚动 */
  useEffect(() => {
    if (!mobileOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [mobileOpen]);

  return (
    <StoreProvider>
      {mobileOpen && (
        <div className="fixed inset-0 z-[45] bg-black/40 md:hidden" aria-hidden onClick={() => setMobileOpen(false)} />
      )}
      {/* 侧边栏内的链接只收起手机抽屉，电脑端保持展开 */}
      <Sidebar open={mobileOpen} desktopOpen={desktopOpen} onClose={() => setMobileOpen(false)} />
      <Topbar onMenu={toggle} sidebarOpen={desktopOpen} />
      <main className={`ml-0 mt-14 min-h-[calc(100vh-3.5rem)] p-4 pb-20 transition-[margin] duration-200 md:p-6 md:pb-6 ${desktopOpen ? "md:ml-56" : "md:ml-0"}`}>{children}</main>
      <Tabbar />
    </StoreProvider>
  );
}
