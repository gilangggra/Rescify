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
storage eksternal, data kembali ke seed saat cold start / pindah instance. Inilah penyebab
error `Shelter with ID 'SHL-04' not found` saat edit/hapus: instance yang menangani request
tidak punya data yang dibuat instance lain.

Kode sekarang:

- memuat snapshot terbaru dari storage **sebelum setiap request `/api`** (shared backend),
- **menyimpan sebelum response sukses dikirim**, jadi request berikutnya (bisa di instance
  lain) sudah melihat perubahan.

### Opsi 1 — Vercel Blob (paling mudah, tanpa kredensial AWS)

1. Vercel Dashboard → project **rescify** → tab **Storage** → **Create Database/Storage**
   → pilih **Blob**.
2. Access: **Private** (data posko tidak boleh publik).
3. Setelah store dibuat, buka tab **Projects** → **Connect to Project** → pilih project
   dan semua environment (Production, Preview, Development).
4. Vercel otomatis menambahkan `BLOB_STORE_ID` + `VERCEL_OIDC_TOKEN` (rotasi otomatis,
   tidak ada secret statis).
5. **Redeploy** project.

Cek:

```bash
curl https://rescify-rho.vercel.app/api/health
# "storage": "blob-json", "persistence_target": "vercel-blob:rescify/store.json"
```

Opsional: ubah path blob dengan `STORE_BLOB_PATH=rescify/store.json`.

### Opsi 2 — Amazon S3

```
STORE_S3_BUCKET=nama-bucket
STORE_S3_KEY=rescify/store.json
AWS_REGION=ap-southeast-1
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
```

Tanpa env di atas, health menampilkan `"storage": "in-memory-json"`.

### Catatan konsistensi

- Backend Blob memakai `useCache: false`, jadi penulisan terbaru langsung terbaca
  (tidak menunggu propagasi cache sampai 60 detik).
- Tetap bukan database: penulisan bersamaan bersifat *last write wins*.
- Latensi API bertambah sedikit karena satu baca/tulis object storage per request.


## Catatan

- Tetap 1 instance logis: S3 menyimpan satu objek JSON, jadi penulisan bersamaan bersifat
  *last write wins*.
- `express.static()` diabaikan Vercel; frontend dilayani dari `dist/public` lewat
  `outputDirectory`, API lewat rewrite `/api/*`.
- Build command: `npm run typecheck && npm run build:client`.
