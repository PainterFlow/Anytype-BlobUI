import { createAnyblobDraft } from "../anyblob-draft.js";
import { createBlobPagesDraft } from "../blob-pages-draft.js";
import { createWebEmbedsDraft } from "../web-embeds-draft.js";
import marked from "../vendor/marked.umd.js";
import "../saved-state.js";
import "../video-player.js";
import "../markdown.js";
import "../markdown-media.js";
import "../external-links.js";
import "../calculator-math.js";
import "../view-catalog.js";
import "../reload-controller.js";
import "../space-catalog.js";
import "../low-level-settings.js";
import "../formula-page.js";
import { createObjectMentionsController } from "../object-mentions.js";
import { createCodexController } from "../codex-page.js";
import React, { useLayoutEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Accessibility, CalendarEvents, KanbanViews, Preferences, preferenceLabels } from "../screens/preferences-accessibility.jsx";
import { Advanced } from "../screens/advanced.jsx";
import { CalculationEditor } from "../screens/kanban-calculations.jsx";
import { AppDialogs, Onboarding, Sidebar, Titlebar, sidebarActionIcons, sidebarLogIcon } from "../screens/shell.jsx";
import { Credits } from "../screens/credits.jsx";
import { SettingsNavigation } from "../screens/settings-navigation.jsx";
import { CodexPage } from "../screens/codex-page.jsx";
import { BlobPagesIntegration } from "../screens/blob-pages.jsx";
import { WebEmbedsGuide, WebEmbedsIntegration } from "../screens/web-embeds.jsx";
import { createCalendarController } from "../calendar-controller.js";
import { createSettingsView, pageTitles } from "../state/settings-view.js";
import { startSettingsApp } from "../app.js";
import { createNativeService } from "../native-service.js";
import { createEditSession } from "../state/edit-session.js";
import { createLogStore, isConnectionFailure } from "../state/log-store.js";
import { closeOpenModals, createModalController } from "../shared/modal-controller.js";
import { CopyIcon } from "../shared/settings-controls.jsx";
import { attachScrollbar } from "../shared/scrollbar-controller.js";
import { bindVisibilityField } from "../shared/visibility-field-controller.js";
import { ControllersProvider } from "../state/controllers-context.jsx";
import { DeveloperGuideReader, MarkdownImageViewer, MarkdownView } from "../screens/documentation.jsx";
import { ComponentCatalog } from "../screens/component-catalog.jsx";
import "../liquid-glass-experiment.css";


const objectMentionsController = createObjectMentionsController();
const codexController = createCodexController({ objectMentions: objectMentionsController });
const controllers = {
  anyblobDraft: createAnyblobDraft(),
  blobPagesDraft: createBlobPagesDraft(),
  webEmbedsDraft: createWebEmbedsDraft(),
  calendar: null,
  formula: window.BlobUI.FormulaPage,
  codex: codexController,
  objectMentions: objectMentionsController,
  appReload: null,
};
window.BlobUI.CodexPage = codexController;
window.BlobUI.ObjectMentions = objectMentionsController;
window.BlobUI.AnyblobDraft = controllers.anyblobDraft;
window.BlobUI.BlobPagesDraft = controllers.blobPagesDraft;
window.BlobUI.WebEmbedsDraft = controllers.webEmbedsDraft;
window.marked = marked;
const calendarController = createCalendarController();
controllers.calendar = calendarController;
window.BlobUI.CalendarPage = calendarController;
const view = createSettingsView();
const updateView = patch => flushSync(() => view.update(patch));
let app;

function useSettingsApplication() {
  useLayoutEffect(() => {
    let cancelled = false;
    let instance = null;
    void import("../sidebar-resize.js").then(() => {
      if (cancelled) return;
      instance = startSettingsApp({ createNativeService, controllers, ui: {
        createModalController,
        closeOpenModals,
        attachScrollbar,
        bindVisibilityField,
        createEditSession,
        createLogStore,
        isConnectionFailure,
      }, view: {
        getSnapshot: view.getSnapshot,
        update: updateView,
        updateSettingsFields: patch => flushSync(() => view.updateSettingsFields(patch)),
      } });
      app = instance;
    });
    return () => {
      cancelled = true;
      instance?.dispose();
      if (app === instance) app = null;
    };
  }, []);
}

function SettingsScreens() {
  useSettingsApplication();
  const { page, preferenceTab, calendarTab, kanbanTab, advancedTab, settingsFields, customThemes, themeDirectory, customThemeDisabled, saveVisible, saveDisabled, discardDisabled, saveBusy,
    documentationOpened, releaseNotesMedia, logRows, logSeverity, copyLogsCopied, logOpen, helpOpen, shortcutRows, creditsOpen, restartVisible, restartDisabled, developerModeDisabled, kanbanStyle, kanbanStyleDisabled, startupMode, startupModeDisabled, releaseChannel = "release", releaseChannelDisabled = true, backgroundExperiment, backgroundExperimentDisabled, backgroundExperimentEffective, fullscreenExperiment, fullscreenExperimentDisabled, fullscreenExperimentEffective, liquidGlassExperiment, liquidGlassExperimentDisabled, liquidGlassExperimentEffective, liquidGlassActive, experimentRollouts, settingsControlsDisabled, calendarColorsDisabled,
    blobuiVersionLabel, anytypeVersionLabel, updateNowVisible, updateNowDisabled, updateNowTitle,
    updateVersionText, updateStatusText, updateStatusError, checkUpdatesLabel, checkUpdatesDisabled,
    updaterControlsDisabled, automaticUpdatesChecked, automaticChecksChecked, backupActionsDisabled, blobBackupStatusText, blobBackupStatusError,
    installDirectoryValue, installDirectoryDisabled, installDirectoryInvalid, installDirectoryBusy, clearCacheDisabled, uninstallDisabled, updaterSettingsError,
    bannerChooseLabel, bannerControlsDisabled, bannerResetVisible } =
    useSyncExternalStore(view.subscribe, view.getSnapshot);
  const settingsProps = { values: settingsFields, onChange: (id, value) => app?.changeSettingField(id, value), settingsControlsDisabled };
  const appSettings = {
    updateVersionText, updateStatusText, updateStatusError, checkUpdatesLabel, checkUpdatesDisabled,
    updaterControlsDisabled, automaticUpdatesChecked, automaticChecksChecked, backupActionsDisabled, blobBackupStatusText, blobBackupStatusError,
    installDirectoryValue, installDirectoryDisabled, installDirectoryInvalid, installDirectoryBusy, clearCacheDisabled, uninstallDisabled, updaterSettingsError,
  };
  const appSettingsActions = {
    onCheckUpdates: () => app?.checkUpdatesAction(),
    onAutomaticUpdatesChange: checked => app?.changeUpdaterSetting("automaticUpdatesEnabled", checked),
    onAutomaticChecksChange: checked => app?.changeUpdaterSetting("automaticChecksEnabled", checked),
    onCreateBlobBackup: () => app?.createBlobBackup(),
    onImportBlobBackup: () => app?.importBlobBackup(),
    onSelectAnytypeFolder: () => app?.selectAnytypeFolder(),
    onInstallDirectoryInput: value => app?.changeInstallDirectory(value),
    onClearCache: () => app?.clearCache(),
    onUninstall: () => app?.openUninstallConfirmation(),
  };
  const mainContent = (
    <main className="main-content">
      <section className="page-content" aria-labelledby="page-title">
        <div className="settings-content">
          <header className="page-heading">
            <h1 id="page-title" tabIndex="-1">{pageTitles[page]}</h1>
            {page === "web-embeds" && <WebEmbedsGuide />}
          </header>
          <div id="preferences-page" className="settings-page" hidden={page !== "preferences"}>
            <Preferences {...settingsProps} customThemes={customThemes} themeDirectory={themeDirectory} customThemeDisabled={customThemeDisabled}
              bannerControls={{ chooseLabel: bannerChooseLabel, disabled: bannerControlsDisabled, resetVisible: bannerResetVisible }}
              bannerActions={{ onChoose: () => app?.chooseBannerImage(), onReset: () => app?.resetBannerImage() }}
              selectedTab={preferenceTab} onSelectTab={index => view.update({ preferenceTab: index })} />
          </div>
          <div id="accessibility-page" className="settings-page" hidden={page !== "accessibility"}><Accessibility {...settingsProps} /></div>
          <div id="calendar-events-page" className="settings-page" hidden={page !== "calendar-events"}>
            <CalendarEvents {...settingsProps} calendarColorsDisabled={calendarColorsDisabled} selectedTab={calendarTab} onSelectTab={index => app?.selectCalendarTab(index)} controller={calendarController} />
          </div>
          <div id="kanban-views-page" className="settings-page" hidden={page !== "kanban-views"}>
            <KanbanViews {...settingsProps} selectedTab={kanbanTab} onSelectTab={index => app?.selectKanbanTab(index)}
              kanbanStyle={kanbanStyle} kanbanStyleDisabled={kanbanStyleDisabled || page !== "kanban-views" || kanbanTab !== 0}
              onKanbanStyleChange={value => app?.changeKanbanStyle(value)} formulaController={controllers.formula} />
          </div>
          <div id="advanced-page" className="settings-page" hidden={page !== "advanced"}><Advanced startupMode={startupMode} startupModeDisabled={startupModeDisabled} onStartupModeChange={value => app?.changeStartupMode(value)} releaseChannel={releaseChannel} releaseChannelDisabled={releaseChannelDisabled} onReleaseChannelChange={value => app?.changeReleaseChannel(value)} backgroundExperiment={backgroundExperiment} backgroundExperimentDisabled={backgroundExperimentDisabled} backgroundExperimentEffective={backgroundExperimentEffective} onBackgroundExperimentChange={value => app?.changeBackgroundExperiment(value)} fullscreenExperiment={fullscreenExperiment} fullscreenExperimentDisabled={fullscreenExperimentDisabled} fullscreenExperimentEffective={fullscreenExperimentEffective} onFullscreenExperimentChange={value => app?.changeFullscreenExperiment(value)} liquidGlassExperiment={liquidGlassExperiment} liquidGlassExperimentDisabled={liquidGlassExperimentDisabled} liquidGlassExperimentEffective={liquidGlassExperimentEffective} onLiquidGlassExperimentChange={value => app?.changeLiquidGlassExperiment(value)} experimentRollouts={experimentRollouts} onLiquidGlassHelp={() => app?.openLiquidGlassExperimentHelp()} alwaysStartFullscreen={settingsFields["always-start-fullscreen"] === true} alwaysStartFullscreenDisabled={fullscreenExperimentEffective !== "enable-full-screen"} onAlwaysStartFullscreenChange={checked => app?.changeSettingField("always-start-fullscreen", checked)}
            advancedLogs={settingsFields["advanced-logs"] === true} onAdvancedLogsChange={checked => app?.changeSettingField("advanced-logs", checked)}
            developerMode={settingsFields["developer-mode"] === true} developerModeDisabled={developerModeDisabled} onDeveloperModeChange={checked => app?.changeSettingField("developer-mode", checked)}
            disableBetaLiquidGlassUi={settingsFields["disable-beta-liquid-glass-ui"] === true} disableBetaLiquidGlassUiDisabled={developerModeDisabled} onDisableBetaLiquidGlassUiChange={checked => app?.changeSettingField("disable-beta-liquid-glass-ui", checked)}
            selectedTab={advancedTab} onSelectTab={index => app?.selectAdvancedTab(index)}
            appSettings={appSettings} appSettingsActions={appSettingsActions} /></div>
          <div id="codex-page" className="settings-page" hidden={page !== "codex"}><CodexPage /></div>
          <div id="blob-pages-page" className="settings-page" hidden={page !== "blob-pages"}><BlobPagesIntegration /></div>
          <div id="web-embeds-page" className="settings-page" hidden={page !== "web-embeds"}><WebEmbedsIntegration /></div>
        </div>
      </section>
      <div className="sr-only" id="save-status" role="status" aria-live="polite">
        <span id="status-message">Loading your current settings…</span>
      </div>
    </main>
  );

  const codexTab = useSyncExternalStore(codexController.subscribeTabs, codexController.getTabSnapshot, codexController.getTabSnapshot);
  const navigation = <SettingsNavigation page={page} onNavigate={name => app?.showSettingsPage(name)}
    onSection={(name, index) => app?.openSection(name, index)} developerMode={settingsFields["developer-mode"] === true}
    sectionIndexes={{ preferences: preferenceTab, "calendar-events": calendarTab, "kanban-views": kanbanTab, advanced: advancedTab, codex: codexTab }} />;
  const LiquidFrame = liquidGlassActive && window.__BLOBUI_LIQUID_COMPONENTS__?.LiquidGlassAppFrame;
  const locationChildren = {
    preferences: preferenceLabels,
    "calendar-events": ["Appearance", "Color by property"],
    "kanban-views": ["Appearance", "Kanban Calculations"],
    advanced: settingsFields["developer-mode"] === true ? ["API Keys", "App Settings", "Experiments"] : ["API Keys", "App Settings"],
    codex: ["Settings", "Permissions"],
    "blob-pages": [],
    "web-embeds": [],
  };
  const locationIndexes = { preferences: preferenceTab, "calendar-events": calendarTab, "kanban-views": kanbanTab, advanced: advancedTab, codex: codexTab };
  const childLocation = locationChildren[page]?.[locationIndexes[page] ?? 0];
  const liquidLocation = childLocation ? `${pageTitles[page]} • ${childLocation}` : pageTitles[page];
  const liquidIcons = {
    ...sidebarActionIcons,
    info: sidebarActionIcons.help,
    log: sidebarLogIcon(logSeverity),
    copy: <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M12 4V3H3v9h1" /></svg>,
    copied: <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="m4 10.5 4 4 8-9" /></svg>,
    clear: <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="m5 5 10 10M15 5 5 15" /></svg>,
  };
  const menuIcon = content => <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{content}</svg>;
  const liquidHelpItems = [
    { label: "What’s New?", icon: menuIcon(<path d="M10 2.5 12 7l4.8.5-3.6 3.2 1 4.8-4.2-2.5-4.2 2.5 1-4.8-3.6-3.2L8 7z" />), onSelect: () => app?.openWhatsNew() },
    { label: "Dev Guide", icon: menuIcon(<path d="M15.9 3.5a5.2 5.2 0 0 0-6.7 6.3l-5.8 5.8a1.6 1.6 0 0 0 2.3 2.3l5.8-5.8a5.2 5.2 0 0 0 6.3-6.7l-3.2 3.2-2.6-2.6z" />), onSelect: () => app?.openDevGuide() },
    { label: "Keybinds", icon: menuIcon(<><rect x="2.5" y="4" width="15" height="12" rx="2" /><path d="M5 8h.01M8 8h.01M11 8h.01M14 8h.01M5 11h.01M8 11h4M14 11h.01M6 14h8" /></>), onSelect: () => app?.openKeybinds() },
    { label: "Credits", icon: menuIcon(<><circle cx="10" cy="8" r="4.5" /><path d="M7.2 11.4 5.8 17l4.2-2 4.2 2-1.4-5.6" /></>), onSelect: () => app?.openCredits() },
  ];
  const liquidActions = {
    saveVisible, saveDisabled, discardDisabled, saveBusy,
    onSave: () => app?.save(), onDiscard: () => app?.openDiscardConfirmation(),
    updateVisible: updateNowVisible, updateDisabled: updateNowDisabled, updateTitle: updateNowTitle, onUpdate: () => app?.applyUpdate(),
    restartVisible, restartDisabled, onRestart: () => app?.requestRestart(),
    onWindowBackground: () => app?.windowAction?.("run_in_background"),
    onWindowMinimize: () => app?.windowAction?.("minimize_window"),
    onWindowFullscreen: () => app?.toggleWindowFullscreen?.().catch(() => {}),
    onWindowClose: () => app?.windowAction?.(["normal", "autostart-background"].includes(backgroundExperimentEffective) ? "quit_app" : "hide_window"),
  };

  return <>
    {!LiquidFrame && <Titlebar backgroundExperiment={backgroundExperimentEffective} fullscreenExperiment={fullscreenExperimentEffective} />}
    <Onboarding />
    <Credits open={creditsOpen} />
    {LiquidFrame ? React.createElement(LiquidFrame, {
      navigation,
      location: liquidLocation,
      backgroundExperiment: backgroundExperimentEffective,
      fullscreenExperiment: fullscreenExperimentEffective,
      icons: liquidIcons,
      actions: liquidActions,
      helpItems: liquidHelpItems,
      logRows,
      logSeverity,
      copyLogsCopied,
      logOpen,
      onToggleLogs: () => app?.toggleLogs(),
    }, mainContent) : <div className="app-shell" id="settings-shell">
      <Sidebar navigation={navigation}
        saveVisible={saveVisible} saveDisabled={saveDisabled} discardDisabled={discardDisabled} saveBusy={saveBusy}
        logRows={logRows} logSeverity={logSeverity} copyLogsCopied={copyLogsCopied} logOpen={logOpen} helpOpen={helpOpen}
        updateNowVisible={updateNowVisible} updateNowDisabled={updateNowDisabled} updateNowTitle={updateNowTitle}
        onUpdateNow={() => app?.applyUpdate()} blobuiVersionLabel={blobuiVersionLabel} anytypeVersionLabel={anytypeVersionLabel}
        restartVisible={restartVisible} restartDisabled={restartDisabled} onRestart={() => app?.requestRestart()}
        onToggleLogs={() => app?.toggleLogs()} onToggleHelp={() => app?.toggleHelp()} onOpenKeybinds={() => app?.openKeybinds()}
        onOpenWhatsNew={() => app?.openWhatsNew()} onOpenDevGuide={() => app?.openDevGuide()} onOpenCredits={() => app?.openCredits()} liquidGlassActive={liquidGlassActive}
        onSave={() => app?.save()} onDiscard={() => app?.openDiscardConfirmation()} />
      {mainContent}
    </div>}
    <AppDialogs formulaContent={<CalculationEditor controller={controllers.formula} />}
      shortcutRows={shortcutRows} onShortcutCapture={action => app?.beginShortcutCapture(action)}
      guideContent={documentationOpened ? <DeveloperGuideReader visible /> : null}
      releaseContent={<MarkdownView id="release-notes-content" className="release-notes-content markdown-content"
        role="region" aria-label="Release notes" tabIndex={0} {...releaseNotesMedia} />} />
    <MarkdownImageViewer />
  </>;
}

export function SettingsRoot() {
  return <ControllersProvider controllers={controllers}><SettingsScreens /></ControllersProvider>;
}

