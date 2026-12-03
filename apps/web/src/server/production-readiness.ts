export class ProductionReadinessError extends Error {
  constructor(readonly component: 'database' | 'federation') {
    super('Canvas is not ready');
    this.name = 'ProductionReadinessError';
  }
}

export async function checkProductionReadinessWith(input: {
  loadRepository: () => Promise<{ checkReadiness(timeoutMs: number): Promise<void> }>;
  createFamilyTransport: () => { probeService(): Promise<unknown> };
}): Promise<void> {
  try {
    const repository = await input.loadRepository();
    await repository.checkReadiness(1000);
  } catch {
    throw new ProductionReadinessError('database');
  }
  try {
    await input.createFamilyTransport().probeService();
  } catch {
    throw new ProductionReadinessError('federation');
  }
}
