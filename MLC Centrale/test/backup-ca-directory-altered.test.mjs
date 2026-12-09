import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupDirectoryVerifier } from '../src/backup-directory-verifier.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'
const sha256 = (v) => createHash('sha256').update(v).digest('hex')
test('refuse une archive v3 dont une enveloppe CA AES-GCM publiée est altérée', async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),'mlc-ca-altered-')); try { const id=randomUUID(), dir=path.join(root,id), key=path.join(root,'key'); await writeFile(key,randomBytes(32)); const crypto=createBackupCrypto({keyFile:key}); const cert=Buffer.from('certificate'), privateKey=Buffer.from('private-key'), dump=Buffer.from('dump'), artifact=Buffer.from('artifact'), h=sha256(artifact); const ca={certificate:{sha256:sha256(cert),byteSize:cert.byteLength,publicKeySha256:'a'.repeat(64)},privateKey:{sha256:sha256(privateKey),byteSize:privateKey.byteLength,publicKeySha256:'b'.repeat(64)}}; const manifest=createBackupManifest({backupId:id,createdAt:'2026-11-28T12:34:56.789Z',migrationNames:['001_initial_schema.sql'],dump:{sha256:sha256(dump),byteSize:dump.byteLength},artifacts:[{artifactId:randomUUID(),storageKey:h,sha256:h,byteSize:artifact.byteLength}],enrollmentCa:ca}); const plain=Buffer.from(JSON.stringify(manifest)); await mkdir(path.join(dir,'artifacts'),{recursive:true}); await mkdir(path.join(dir,'enrollment-ca')); await Promise.all([writeFile(path.join(dir,'manifest.json.aesgcm'),crypto.encrypt(plain)),writeFile(path.join(dir,'postgres.dump.aesgcm'),crypto.encrypt(dump)),writeFile(path.join(dir,'artifacts',`${h}.aesgcm`),crypto.encrypt(artifact)),writeFile(path.join(dir,'enrollment-ca','certificate.pem.aesgcm'),crypto.encrypt(cert))]); const altered=crypto.encrypt(privateKey); altered[altered.length-1]^=0xff; await writeFile(path.join(dir,'enrollment-ca','private-key.pem.aesgcm'),altered); assert.deepEqual(await createBackupDirectoryVerifier({crypto}).inspect({backupDirectory:dir}),{backupId:id,createdAt:null,complete:false,verified:false}) } finally { await rm(root,{recursive:true,force:true}) }
})
