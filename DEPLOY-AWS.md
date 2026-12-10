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

Prasyarat: repo `gilangggra/Rescify` berisi perubahan ini (commit + push).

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

## Opsi C — Elastic Beanstalk (upload ZIP, tanpa Docker)

1. Build dulu secara lokal: `npm ci && npm run build`.
2. ZIP **tanpa** `node_modules` dan `dist`? Jangan — sertakan `dist/` hasil build, lalu di EB
   set start command `node dist/server/server/index.js`.
3. Buat environment **Node.js 22** di Elastic Beanstalk, upload ZIP.
4. Platform EB meneruskan `PORT=8080`; server sudah membaca `process.env.PORT`.

Cara paling aman: gunakan `Dockerfile` (Opsi B) atau `apprunner.yaml` (Opsi A).

---

## Biaya & catatan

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
