import { MemoryStore } from '../src/index.ts';
import { runDomainStoreConformance } from '../src/testing/conformance.ts';

runDomainStoreConformance('MemoryStore', async () => {
  const store = new MemoryStore();
  const connectionA = store.seedConnection({ tenantId: 'TA', phoneNumberId: 'PNA', wabaId: 'WA' });
  const connectionB = store.seedConnection({ tenantId: 'TB', phoneNumberId: 'PNB', wabaId: 'WB' });
  return { store, tenantA: 'TA', tenantB: 'TB', connectionA, connectionB };
});
