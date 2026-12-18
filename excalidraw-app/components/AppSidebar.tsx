import { DefaultSidebar } from "@excalidraw/excalidraw";

// The upstream comments/presentation tabs only advertised Excalidraw+,
// so the self-hosted build keeps just the default (library) sidebar.
export const AppSidebar = () => {
  return <DefaultSidebar />;
};
