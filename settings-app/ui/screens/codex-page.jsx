import React, { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { ObjectMentions } from "./object-mentions.jsx";
import { AnyblobAdvancedSettings, CodexIntegration } from "./codex-integration.jsx";
import { CodexPermissions } from "./codex-permissions.jsx";
import { Tabs } from "../shared/tabs.jsx";
import { useControllers } from "../state/controllers-context.jsx";

export function CodexPage() {
  const root = useRef(null);
  const controller=useControllers().codex;
  const selected=useSyncExternalStore(controller.subscribeTabs,controller.getTabSnapshot,controller.getTabSnapshot);
  useLayoutEffect(() => {
    controller.attach({ root: root.current });
  }, []);
  return <div className="codex-react-page" ref={root}>
    <Tabs id="codex-tabs" label="Anyblob" selected={selected} onSelect={index=>controller.select(index)} useChildPanels items={[
      {tabId:"codex-tab-0",panelId:"codex-panel-0",title:"Settings"},
      {tabId:"codex-tab-1",panelId:"codex-panel-1",title:"Permissions"},
    ]}>
      {[
        <section><CodexIntegration /><ObjectMentions /><AnyblobAdvancedSettings /></section>,
        <section><CodexPermissions /></section>,
      ]}
    </Tabs>
  </div>;
}
