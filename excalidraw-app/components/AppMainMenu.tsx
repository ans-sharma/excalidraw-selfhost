import {
  brainIcon,
  eyeIcon,
  LoadIcon,
  pdfIcon,
  PlusIcon,
  save,
} from "@excalidraw/excalidraw/components/icons";
import { MainMenu, useEditorInterface } from "@excalidraw/excalidraw/index";
import React from "react";

import { isDevEnv } from "@excalidraw/common";

import type { Theme } from "@excalidraw/element/types";

import { LanguageList } from "../app-language/LanguageList";

import { saveDebugState } from "./DebugCanvas";

export const AppMainMenu: React.FC<{
  onCollabDialogOpen: () => any;
  isCollaborating: boolean;
  isCollabEnabled: boolean;
  theme: Theme | "system";
  refresh: () => void;
  onServerSave: () => void;
  onServerSaveAs: () => void;
  onServerOpen: () => void;
  currentServerDrawing: string | null;
  onExportPdf: () => void;
  onNewDrawing: () => void;
  /** null while the optional MCP server is off */
  onMcpOpen: (() => void) | null;
}> = React.memo((props) => {
  // the Share button (top right) covers this, except on phones where it's hidden
  const isPhone = useEditorInterface().formFactor === "phone";
  return (
    <MainMenu>
      <MainMenu.Item icon={PlusIcon} onSelect={props.onNewDrawing}>
        New drawing
      </MainMenu.Item>
      <MainMenu.Item icon={LoadIcon} onSelect={props.onServerOpen}>
        Open from server…
      </MainMenu.Item>
      <MainMenu.Item icon={save} onSelect={props.onServerSave}>
        {props.currentServerDrawing
          ? `Save "${props.currentServerDrawing}"`
          : "Save to server"}
      </MainMenu.Item>
      {props.currentServerDrawing && (
        <MainMenu.Item icon={save} onSelect={props.onServerSaveAs}>
          Save to server as…
        </MainMenu.Item>
      )}
      <MainMenu.Separator />
      <MainMenu.DefaultItems.LoadScene />
      <MainMenu.DefaultItems.SaveToActiveFile />
      <MainMenu.DefaultItems.Export />
      <MainMenu.DefaultItems.SaveAsImage />
      <MainMenu.Item icon={pdfIcon} onSelect={props.onExportPdf}>
        Export as PDF…
      </MainMenu.Item>
      {props.isCollabEnabled && isPhone && (
        <MainMenu.DefaultItems.LiveCollaborationTrigger
          isCollaborating={props.isCollaborating}
          onSelect={() => props.onCollabDialogOpen()}
        />
      )}
      {props.onMcpOpen && (
        <MainMenu.Item icon={brainIcon} onSelect={props.onMcpOpen}>
          AI agents (MCP)…
        </MainMenu.Item>
      )}
      <MainMenu.DefaultItems.CommandPalette className="highlighted" />
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      {isDevEnv() && (
        <MainMenu.Item
          icon={eyeIcon}
          onSelect={() => {
            if (window.visualDebug) {
              delete window.visualDebug;
              saveDebugState({ enabled: false });
            } else {
              window.visualDebug = { data: [] };
              saveDebugState({ enabled: true });
            }
            props?.refresh();
          }}
        >
          Visual Debug
        </MainMenu.Item>
      )}
      <MainMenu.Separator />
      <MainMenu.DefaultItems.Preferences />
      <MainMenu.DefaultItems.ToggleTheme allowSystemTheme theme={props.theme} />
      <MainMenu.ItemCustom>
        <LanguageList style={{ width: "100%" }} />
      </MainMenu.ItemCustom>
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
});
