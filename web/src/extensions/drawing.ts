import { createTLSchema, type TLArrowBinding, type TLRecord, type TLPage, type TLShape } from '@tldraw/tlschema';

export function byIndex(a: { index: string }, b: { index: string }) {
  return a.index < b.index ? -1 : a.index > b.index ? 1 : 0;
}

export function readDrawing(content: string) {
  const { tldrawFileFormatVersion, schema, records } = JSON.parse(content);
  if (tldrawFileFormatVersion !== 1 || !schema || !Array.isArray(records)) throw Error('Invalid .tldr');
  const store = Object.fromEntries(records.map((record: TLRecord) => [record.id, record]));
  const migrated = createTLSchema().migrateStoreSnapshot({ store, schema });
  if (migrated.type !== 'success') throw Error(migrated.reason);

  const pages: TLPage[] = [];
  const children = new Map<string, TLShape[]>();
  const bindings = new Map<string, TLArrowBinding>();
  const images = new Map<string, string>();
  for (const record of Object.values(migrated.value)) {
    if (record.typeName === 'page') pages.push(record);
    if (record.typeName === 'shape') {
      const list = children.get(record.parentId) ?? [];
      list.push(record);
      children.set(record.parentId, list);
    }
    if (record.typeName === 'binding' && record.type === 'arrow') {
      bindings.set(record.fromId + ':' + record.props.terminal, record);
    }
    // Don't contact external hosts from the session page.
    if (record.typeName === 'asset' && record.type === 'image' && record.props.src &&
        /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(record.props.src)) {
      images.set(record.id, record.props.src);
    }
  }
  if (!pages.length) throw Error('Missing page');
  for (const list of children.values()) list.sort(byIndex);
  return { pages: pages.sort(byIndex), children, images, bindings };
}
