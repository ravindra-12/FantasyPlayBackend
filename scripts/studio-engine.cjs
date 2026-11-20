// Use the installed engine directly so Studio needn't replace a loaded Windows DLL.
if (process.platform === "win32") {
  process.env.PRISMA_QUERY_ENGINE_LIBRARY ??= require.resolve(
    "@prisma/engines/query_engine-windows.dll.node"
  );
}
