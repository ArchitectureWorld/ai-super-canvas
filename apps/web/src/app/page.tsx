import { getModelCatalog } from '@ai-super-canvas/ai';
import { connection } from 'next/server';
import { ProductWorkbench } from '../components/product-workbench';

export default async function HomePage() {
  await connection();
  return <ProductWorkbench modelCatalog={getModelCatalog()} />;
}
