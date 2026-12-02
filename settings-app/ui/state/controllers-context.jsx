import React, { createContext, useContext } from "react";

const ControllersContext = createContext(null);

export function ControllersProvider({ controllers, children }) {
  return <ControllersContext.Provider value={controllers}>{children}</ControllersContext.Provider>;
}

export function useControllers() {
  const controllers = useContext(ControllersContext);
  if (!controllers) throw new Error("Settings controllers are not available outside the application provider.");
  return controllers;
}
