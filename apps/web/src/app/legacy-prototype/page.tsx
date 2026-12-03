import { notFound } from 'next/navigation';

export default async function LegacyPrototypePage() {
  if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') notFound();

  const [react, server, catalog, controls] = await Promise.all([
    import('react'),
    import('next/server'),
    import('@ai-super-canvas/ai'),
    import('@/components/workspace-prototype'),
  ]);
  await server.connection();
  return react.createElement(controls.WorkspacePrototype, {
    modelCatalog: catalog.getModelCatalog(),
  });
}
