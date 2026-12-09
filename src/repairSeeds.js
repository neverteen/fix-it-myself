const demoRepairIds = new Set(['tap', 'chair', 'socket']);
const seededToolOwnership = new Map([
  ['spanner', true], ['screwdrivers', true], ['pliers', true], ['hammer', true],
  ['drill', true], ['tape', true], ['level', true], ['gloves', false], ['goggles', false],
]);

export function isDemoRepair(repair) {
  return Boolean(repair && demoRepairIds.has(repair.id));
}

export function removeDemoRepairs(repairs) {
  return Array.isArray(repairs) ? repairs.filter(repair => !isDemoRepair(repair)) : [];
}

export function removeSeededToolSelection(tools, shopping) {
  const matchesSeed = Array.isArray(tools)
    && tools.length === seededToolOwnership.size
    && tools.every(tool => seededToolOwnership.has(tool?.id) && tool.owned === seededToolOwnership.get(tool.id));
  if (!matchesSeed) return { tools, shopping };
  const cleanTools = tools.map(tool => ({ ...tool, owned: false }));
  const cleanShopping = Array.isArray(shopping) && shopping.length === 2
    && shopping.includes('gloves') && shopping.includes('goggles')
    ? []
    : shopping;
  return { tools: cleanTools, shopping: cleanShopping };
}
