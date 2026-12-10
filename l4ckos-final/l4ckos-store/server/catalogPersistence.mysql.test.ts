import { beforeAll, afterAll, expect, it } from 'vitest';
import mysql from 'mysql2/promise';
import { readFile } from 'node:fs/promises';
import { updateProductWithCatalog, getDb, safeDatabaseErrorDiagnostic } from './db';
import { productImages } from '../drizzle/schema';
const enabled = process.env.CATALOG_MYSQL_TEST === '1';
let connection: mysql.Connection;
beforeAll(async () => {
 if (!enabled) return;
 const url = new URL(process.env.DATABASE_URL!);
 if (url.hostname !== '127.0.0.1' || url.pathname !== '/l4ckos_test_catalog') throw new Error('Disposable target required');
 connection = await mysql.createConnection(url.toString());
 const ddl = await readFile(new URL('./fixtures/catalog-production-20261210.sql', import.meta.url), 'utf8');
 for (const statement of ddl.split(';').filter(s => s.trim())) await connection.query(statement);
 await connection.execute("INSERT INTO products (id,name,category,price,optionColors) VALUES (51,'Synthetic XIV Bis','camisas',9990,?)", [JSON.stringify(['Preta','Branca'])]);
});
afterAll(async () => { if(connection) await connection.end(); const db=enabled ? await getDb():null; if(db) await (db as any).$client.end(); });
it.skipIf(!enabled)('reproduces the deployed static Drizzle INSERT with real MySQL defaults', async () => {
 const db = await getDb();
 await db!.insert(productImages).values({productId:51,imageUrl:'/uploads/original-detail.webp',color:'Preta',order:0});
 const [rows] = await connection.query<any[]>('SELECT id,createdAt FROM productImages');
 expect(rows[0].id).toBeGreaterThan(0);expect(rows[0].createdAt).toBeTruthy();
});
it.skipIf(!enabled)('persists independent color galleries, metadata and IDs across updates', async () => {
 const images = ['Preta','Branca'].flatMap(color => Array.from({length:5},(_,i)=>({imageUrl:`/uploads/${color}-${i}.webp`,color,alt:`${color} ${i}`,imageThumbnailUrl:`/uploads/${color}-${i}-thumb.webp`})));
 await updateProductWithCatalog({id:51,product:{name:'Synthetic changed'},images});
 const [first] = await connection.query<any[]>('SELECT * FROM productImages ORDER BY `order`');
 expect(first).toHaveLength(10);
 await updateProductWithCatalog({id:51,product:{description:'Reopened'},images:[...images.slice(0,5).reverse(),...images.slice(5)]});
 const [second] = await connection.query<any[]>('SELECT * FROM productImages ORDER BY `order`');
 expect(second.map(r=>r.id).sort()).toEqual(first.map(r=>r.id).sort());
 expect(second[0].alt).toBe('Preta 4'); expect(second[5].color).toBe('Branca');
 await updateProductWithCatalog({id:51,product:{},images:second.map(r=>r.imageUrl)});
 const [metadata] = await connection.query<any[]>('SELECT * FROM productImages ORDER BY `order`');
 expect(metadata.map(r=>[r.id,r.color,r.alt,r.imageThumbnailUrl])).toEqual(second.map(r=>[r.id,r.color,r.alt,r.imageThumbnailUrl]));
});
it.skipIf(!enabled)('rolls back product changes, deletes and inserts after a controlled driver failure', async () => {
 const [before] = await connection.query<any[]>('SELECT * FROM productImages ORDER BY id');
 const [productsBefore] = await connection.query<any[]>('SELECT name FROM products WHERE id=51');
 await connection.query("CREATE TRIGGER catalog_synthetic_failure BEFORE INSERT ON productImages FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic controlled failure'");
 let error:unknown;
 try { await updateProductWithCatalog({id:51,product:{name:'Must roll back'},images:[{imageUrl:'/uploads/fail.webp',color:'Preta'}]}); }catch(e){error=e;}
 expect(safeDatabaseErrorDiagnostic(error)).toMatchObject({errno:1644,sqlState:'45000'});
 const [after] = await connection.query<any[]>('SELECT * FROM productImages ORDER BY id');
 const [productsAfter] = await connection.query<any[]>('SELECT name FROM products WHERE id=51');
 expect(after).toEqual(before); expect(productsAfter).toEqual(productsBefore);
 await connection.query('DROP TRIGGER catalog_synthetic_failure');
});
