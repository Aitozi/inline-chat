const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("inlineChatDesktop", {
  chooseRepository: () => ipcRenderer.invoke("inline-chat:choose-repository"),
  onOpenRepository: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("inline-chat:open-repository", listener);
    return () => ipcRenderer.removeListener("inline-chat:open-repository", listener);
  },
  onFindCode: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("inline-chat:find-code", listener);
    return () => ipcRenderer.removeListener("inline-chat:find-code", listener);
  },
});
