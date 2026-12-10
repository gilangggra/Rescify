# Deploy Rescify ke Vercel

Production: https://rescify-rho.vercel.app

## Kenapa dulu muncul `JSON.parse: unexpected character at line 1 column 1`?

Bukan bug data/CRUD. Semua request `/api/*` mengembalikan **500** dari Vercel:

```
A server error has occurred
FUNCTION_INVOCATION_FAILED
```

Penyebabnya konflik format modul:

- `tsconfig.json` memakai `"module": "ESNext"`.
- `package.json` **tidak** punya `"type": "module"`.

Vercel meng-compile TypeScript di `api/` menjadi **ESM** (`export default`), tetapi Node
membaca file `.js` itu sebagai **CommonJS** (karena tidak ada `type: module`), sehingga
muncul `SyntaxError: Unexpected token 'export'` dan function langsung mati.

Akibatnya client menerima body teks (`"A server error has occurred"`), lalu `res.json()`
melempar error `unexpected character` — termasuk saat halaman pertama kali dibuka.

## Perbaikan yang dipakai

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "CommonJS",
    "moduleResolution": "node"
  },
  "include": ["src/**/*", "api/**/*"]
}
```

- `vite.config.ts` dikeluarkan dari `include` karena `@tailwindcss/vite` hanya menyediakan
  tipe `.d.mts` yang butuh `moduleResolution: bundler`. Vite tetap membacanya sendiri.
- `api/index.ts` sekarang membungkus inisialisasi Express dengan `try/catch` dan
  mengembalikan error dalam bentuk JSON, jadi masalah berikutnya tidak lagi berupa teks 500.

## Endpoint diagnostik

```bash
curl https://rescify-rho.vercel.app/api/ping    # {"ok":true,...}
curl https://rescify-rho.vercel.app/api/health  # status Rescify
```

## Persistensi data di Vercel

Filesystem function Vercel **read-only** dan tiap instance punya memori sendiri. Tanpa
storage eksternal, data kembali ke seed saat cold start / pindah instance. Ini bukan
masalah refresh browser.

Aktifkan backend S3 (bukan database) lewat **Project → Settings → Environment Variables**:

```
STORE_S3_BUCKET=nama-bucket
STORE_S3_KEY=rescify/store.json
AWS_REGION=ap-southeast-1
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
```

Lalu **Redeploy**. Cek:

```bash
curl https://rescify-rho.vercel.app/api/health
# "storage": "s3-json", "persistence_target": "s3://..."
```

Tanpa env tersebut, health akan menampilkan `"storage": "in-memory-json"` — artinya data
hanya hidup selama instance masih warm.

Alternatif tanpa kredensial AWS: Vercel Blob (`@vercel/blob`). Bilang saja kalau mau saya
tambahkan sebagai backend ketiga.

## Catatan

- Tetap 1 instance logis: S3 menyimpan satu objek JSON, jadi penulisan bersamaan bersifat
  *last write wins*.
- `express.static()` diabaikan Vercel; frontend dilayani dari `dist/public` lewat
  `outputDirectory`, API lewat rewrite `/api/*`.
- Build command: `npm run typecheck && npm run build:client`.
