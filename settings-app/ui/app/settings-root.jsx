import { createAnyblobDraft } from "../anyblob-draft.js";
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
  calendar: null,
  formula: window.BlobUI.FormulaPage,
  codex: codexController,
  objectMentions: objectMentionsController,
  appReload: null,
};
window.BlobUI.CodexPage = codexController;
window.BlobUI.ObjectMentions = objectMentionsController;
window.BlobUI.AnyblobDraft = controllers.anyblobDraft;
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
    documentationOpened, releaseNotesMedia, logRows, logSeverity, copyLogsCopied, logOpen, helpOpen, shortcutRows, creditsOpen, restartVisible, restartDisabled, developerModeDisabled, kanbanStyle, kanbanStyleDisabled, startupMode, startupModeDisabled, releaseChannel = "release", releaseChannelDisabled = true, backgroundExperiment, backgroundExperimentDisabled, fullscreenExperiment, fullscreenExperimentDisabled, liquidGlassExperiment, liquidGlassExperimentDisabled, liquidGlassActive, settingsControlsDisabled, calendarColorsDisabled,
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
          <header className="page-heading"><h1 id="page-title" tabIndex="-1">{pageTitles[page]}</h1></header>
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
          <div id="advanced-page" className="settings-page" hidden={page !== "advanced"}><Advanced startupMode={startupMode} startupModeDisabled={startupModeDisabled} onStartupModeChange={value => app?.changeStartupMode(value)} releaseChannel={releaseChannel} releaseChannelDisabled={releaseChannelDisabled} onReleaseChannelChange={value => app?.changeReleaseChannel(value)} backgroundExperiment={backgroundExperiment} backgroundExperimentDisabled={backgroundExperimentDisabled} onBackgroundExperimentChange={value => app?.changeBackgroundExperiment(value)} fullscreenExperiment={fullscreenExperiment} fullscreenExperimentDisabled={fullscreenExperimentDisabled} onFullscreenExperimentChange={value => app?.changeFullscreenExperiment(value)} liquidGlassExperiment={liquidGlassExperiment} liquidGlassExperimentDisabled={liquidGlassExperimentDisabled} onLiquidGlassExperimentChange={value => app?.changeLiquidGlassExperiment(value)} onLiquidGlassHelp={() => app?.openLiquidGlassExperimentHelp()} alwaysStartFullscreen={settingsFields["always-start-fullscreen"] === true} alwaysStartFullscreenDisabled={fullscreenExperiment !== "enable-full-screen"} onAlwaysStartFullscreenChange={checked => app?.changeSettingField("always-start-fullscreen", checked)}
            developerMode={settingsFields["developer-mode"] === true} developerModeDisabled={developerModeDisabled} onDeveloperModeChange={checked => app?.changeSettingField("developer-mode", checked)} selectedTab={advancedTab} onSelectTab={index => app?.selectAdvancedTab(index)}
            appSettings={appSettings} appSettingsActions={appSettingsActions} /></div>
          <div id="codex-page" className="settings-page" hidden={page !== "codex"}><CodexPage /></div>
        </div>
      </section>
      <div className="sr-only" id="save-status" role="status" aria-live="polite">
        <span id="status-message">Loading your current settings…</span>
      </div>
    </main>
  );

  const navigation = <SettingsNavigation page={page} onNavigate={name => app?.showSettingsPage(name)}
    onSection={(name, index) => app?.openSection(name, index)} developerMode={settingsFields["developer-mode"] === true}
    sectionIndexes={{ preferences: preferenceTab, "calendar-events": calendarTab, "kanban-views": kanbanTab, advanced: advancedTab, codex: 0 }} />;
  const LiquidFrame = liquidGlassActive && window.__BLOBUI_LIQUID_COMPONENTS__?.LiquidGlassAppFrame;
  const locationChildren = {
    preferences: preferenceLabels,
    "calendar-events": ["Appearance", "Color by property"],
    "kanban-views": ["Appearance", "Kanban Calculations"],
    advanced: settingsFields["developer-mode"] === true ? ["API Key", "App Settings", "Experiments"] : ["API Key", "App Settings"],
    codex: ["Settings", "Permissions"],
  };
  const locationIndexes = { preferences: preferenceTab, "calendar-events": calendarTab, "kanban-views": kanbanTab, advanced: advancedTab, codex: 0 };
  const childLocation = locationChildren[page]?.[locationIndexes[page] ?? 0];
  const liquidLocation = childLocation ? `${pageTitles[page]} • ${childLocation}` : pageTitles[page];
  const liquidIcons = {
    ...sidebarActionIcons,
    info: sidebarActionIcons.help,
    log: sidebarLogIcon(logSeverity),
    copy: <CopyIcon />,
    clear: <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>,
  };
  const menuIcon = content => <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{content}</svg>;
  const liquidHelpItems = [
    { label: "What’s New?", icon: menuIcon(<><path d="M4 8h12v9H4z" /><path d="M3 5h14v3H3zM10 5v12M10 5s-4 .2-5-1.5C4 1.6 7 1 8 3l2 2Zm0 0s4 .2 5-1.5C16 1.6 13 1 12 3l-2 2Z" /></>), onSelect: () => app?.openWhatsNew() },
    { label: "Dev Guide", icon: menuIcon(<><path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H17v13.5H6.5A2.5 2.5 0 0 0 4 18V4.5Z" /><path d="M4 15.5A2.5 2.5 0 0 1 6.5 13H17M7.5 5.5h5" /></>), onSelect: () => app?.openDevGuide() },
    { label: "Keybinds", icon: menuIcon(<><rect x="2.5" y="5.5" width="15" height="9" rx="2" /><path d="M5.5 8.5h.01M8.5 8.5h.01M11.5 8.5h.01M14.5 8.5h.01M6 11.5h8" /></>), onSelect: () => app?.openKeybinds() },
    { label: "Credits", icon: menuIcon(<><circle cx="10" cy="6" r="3" /><path d="M4.5 17c.7-3 2.8-4.5 5.5-4.5s4.8 1.5 5.5 4.5" /></>), onSelect: () => app?.openCredits() },
  ];
  const liquidActions = {
    saveVisible, saveDisabled, discardDisabled, saveBusy,
    onSave: () => app?.save(), onDiscard: () => app?.openDiscardConfirmation(),
    updateVisible: updateNowVisible, updateDisabled: updateNowDisabled, updateTitle: updateNowTitle, onUpdate: () => app?.applyUpdate(),
    restartVisible, restartDisabled, onRestart: () => app?.requestRestart(),
  };

  return <>
    {!LiquidFrame && <Titlebar backgroundExperiment={backgroundExperiment} fullscreenExperiment={fullscreenExperiment} />}
    <Onboarding />
    <Credits open={creditsOpen} />
    {LiquidFrame ? React.createElement(LiquidFrame, {
      navigation,
      location: liquidLocation,
      backgroundExperiment,
      fullscreenExperiment,
      icons: liquidIcons,
      actions: liquidActions,
      helpItems: liquidHelpItems,
      logRows,
      logSeverity,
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

