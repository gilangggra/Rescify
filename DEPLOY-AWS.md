# Deploy Rescify ke AWS

Project ini adalah **Express + Vite** (API + static frontend dalam satu proses Node.js),
jadi paling mudah dijalankan sebagai service container/Node managed runtime.

Dua file sudah disiapkan:

- `apprunner.yaml` — konfigurasi **AWS App Runner** (deploy langsung dari GitHub, tanpa Docker).
- `Dockerfile` + `.dockerignore` — image produksi (untuk App Runner via ECR / ECS / EC2).

> Catatan: `src/server/index.ts` sudah diperbaiki agar menyajikan frontend hasil build dari
> `dist/public` saat mode produksi (sebelumnya path-nya salah sehingga `GET /` 404).

---

## Opsi A — App Runner dari GitHub (paling mudah, tanpa CLI)

Prasyarat: repo `gilangggra/Rescify` berisi perubahan ini (commit + push). Commit lokal sudah
dibuat, tapi push harus dari akun GitHub pemilik repo (`gilangggra`).

1. Buka **AWS Console** → cari **App Runner** → **Create an App Runner service**.
2. **Source**:
   - Repository type: **Source code repository**
   - Provider: **GitHub** → **Add new** → authorize GitHub → pilih repo `gilangggra/Rescify`, branch `main`.
   - Deployment trigger: **Automatic** (setiap push ke `main` otomatis deploy ulang).
3. **Configure build**:
   - Configuration file: **Use a configuration file** (`apprunner.yaml` sudah ada di root repo).
   - Runtime: `Node.js 22`.
4. **Configure service**:
   - Service name: `rescify`
   - CPU/Memory: `1 vCPU / 2 GB` (cukup untuk demo)
   - Environment variables: tambahkan `NODE_ENV=production` (opsional, sudah ada di `apprunner.yaml`)
   - Port: `8080`
5. **Health check**: HTTP, path `/api/health`, interval 10s.
6. **Create & deploy** → tunggu status **Running** → buka URL `https://xxxxx.<region>.awsapprunner.com`.

Verifikasi:

```bash
curl https://<url-apprunner>/api/health
curl -I https://<url-apprunner>/
```

### Penting: batasi jumlah instance ke 1

Data disimpan **in-memory** (`src/server/store/jsonStore.ts`). Jika App Runner menjalankan
lebih dari satu instance, tiap instance punya data sendiri dan data hilang saat restart/deploy.

Di console App Runner → service → **Configuration** → **Auto scaling**:

- Min instances: `1`
- Max instances: `1`

Untuk data permanen, langkah berikutnya adalah mengganti `jsonStore` dengan **DynamoDB**
(atau RDS). Beri tahu saya kalau mau saya kerjakan.

---

## Opsi B — Docker + ECR + App Runner

Butuh: AWS CLI v2 + Docker daemon aktif.

```bash
# 1. Login & buat repo ECR
aws ecr create-repository --repository-name rescify --region ap-southeast-1

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
REGION=ap-southeast-1
IMAGE="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/rescify:latest"

# 2. Build & push image
aws ecr get-login-password --region $REGION \
  | docker login --username AWS --password-stdin "$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"
docker build -t rescify .
docker tag rescify "$IMAGE"
docker push "$IMAGE"

# 3. Buat service App Runner dari image (port 3000)
aws apprunner create-service \
  --service-name rescify \
  --source-configuration "{
    \"ImageRepository\": {
      \"ImageIdentifier\": \"$IMAGE\",
      \"ImageRepositoryType\": \"ECR\",
      \"ImageConfiguration\": { \"Port\": \"3000\" }
    },
    \"AutoDeploymentsEnabled\": true,
    \"AuthenticationConfiguration\": {
      \"AccessRoleArn\": \"arn:aws:iam::$ACCOUNT_ID:role/AppRunnerECRAccessRole\"
    }
  }" \
  --instance-configuration '{"Cpu":"1 vCPU","Memory":"2 GB"}' \
  --health-check-configuration '{"Protocol":"HTTP","Path":"/api/health","Interval":10,"Timeout":5,"HealthyThreshold":1,"UnhealthyThreshold":5}' \
  --region $REGION
```

Untuk update berikutnya cukup `docker build/push`; App Runner auto-deploy jika
`AutoDeploymentsEnabled: true`.

---

## Opsi C — Elastic Beanstalk (upload ZIP, tanpa Docker/CLI/GitHub)

Zip siap upload sudah dibuat: **`dist/rescify-eb.zip`** (berisi `dist/` hasil build +
`package.json` + `package-lock.json`; dependency di-install oleh platform).

1. AWS Console → **Elastic Beanstalk** → **Create application**.
2. Application name: `rescify`. Platform: **Node.js 22** (Amazon Linux 2023).
3. Application code: **Upload your code** → pilih `dist/rescify-eb.zip`.
4. Preset: **Single instance** (cukup untuk demo; hindari multi-instance karena data in-memory).
5. **Next** sampai **Submit** → tunggu environment **Health: Ok** (±3–5 menit).
6. Buka URL environment (`http://rescify.xxx.<region>.elasticbeanstalk.com`).

Platform menjalankan `npm start` (`node dist/server/server/index.js`) dan mengisi `PORT=8080`.
Server sudah membaca `process.env.PORT`, jadi tidak perlu konfigurasi tambahan.

Untuk update: build ulang lalu zip lagi.

```bash
npm run build
zip -qr dist/rescify-eb.zip package.json package-lock.json dist -x '*.DS_Store'
```

---

## Persistensi data tanpa database

Data tetap dilayani dari memori, tetapi setiap request yang mengubah data
(`POST`/`PUT`/`DELETE` yang sukses) otomatis disimpan ke storage:

| Backend | Aktif saat | Lokasi | Tahan restart/redeploy |
| --- | --- | --- | --- |
| `memory` | `NODE_ENV=test` atau file tidak bisa ditulis | RAM | Tidak |
| `file` | default | `data/store.json` (bisa diubah via `STORE_FILE`) | Tahan restart proses; **hilang jika instance diganti/redeploy** |
| `s3` | `STORE_S3_BUCKET` di-set | `s3://<bucket>/rescify/store.json` | **Ya** |

Cek backend aktif:

```bash
curl https://<url>/api/health   # lihat field "storage" dan "persistence_target"
```

### Mengaktifkan S3 (disarankan untuk AWS)

1. Buat bucket S3 (Region sama dengan EB/App Runner), **Block all public access: On**.
2. Beri izin ke role instance:
   - Elastic Beanstalk: role **EC2 instance profile** (`aws-elasticbeanstalk-ec2-role`)
   - App Runner: role **instance** service
   - Policy tambahan:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject"],
         "Resource": "arn:aws:s3:::NAMA-BUCKET/rescify/*"
       }
     ]
   }
   ```

3. Set environment variables di service:

   ```
   STORE_S3_BUCKET=nama-bucket
   STORE_S3_KEY=rescify/store.json      # opsional
   AWS_REGION=ap-southeast-1            # atau region project kamu
   ```

4. Restart/redeploy. Saat boot pertama, seed data otomatis ditulis ke S3.

### Elastic Beanstalk (langkah singkat)

Setelah environment jadi: **Configuration → Environment properties** → tambahkan
`STORE_S3_BUCKET` dan `AWS_REGION` → **Apply**. Tidak perlu upload ulang ZIP.

### Catatan penting

- Tetap jalankan **1 instance**. S3 menyimpan satu objek JSON; kalau banyak instance
  menulis bersamaan, yang terakhir menang (last-write-wins).
- Ini **bukan database**: tidak ada transaksi/locking. Cocok untuk demo/tugas dengan
  trafik rendah.
- File mode di App Runner/Docker bersifat sementara (filesystem container hilang saat
  redeploy) — gunakan S3 di sana.

---

## Biaya & catatan lain

- App Runner: ada biaya instance per jam + request; dengan 1 vCPU/2 GB kira-kira
  **±USD 25/bulan jika menyala 24 jam**. Untuk demo/tugas, matikan service jika tidak dipakai.
- App Runner butuh **port 8080** untuk source-based, **3000** untuk image (sesuai `EXPOSE`).
- Health check: `GET /api/health` mengembalikan `200` dengan ringkasan data.
- CORS saat ini terbuka untuk semua origin (`app.use(cors())`). Persempit jika sudah production.

## Troubleshooting

| Gejala | Penyebab / solusi |
| --- | --- |
| `GET /` 404 | Frontend belum ter-build. Pastikan `npm run build` jalan (App Runner: cek build log). |
| Service unhealthy | Aplikasi tidak listen di `PORT` yang dikonfigurasi. Pastikan port App Runner = 8080 (source) / 3000 (image). |
| Data berubah/hilang | In-memory store + lebih dari 1 instance. Set max instances = 1. |
| Build gagal `tsc` | Pastikan `devDependencies` ter-install (pakai `npm ci`, bukan `npm ci --omit=dev` di tahap build). |
