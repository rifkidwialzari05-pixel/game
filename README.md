# Quizora

Quizora adalah aplikasi kuis multiplayer untuk Vercel. Host membuat game, membagikan kode enam digit atau QR, lalu pemain bergabung dari perangkat masing-masing.

## Deploy ke Vercel

1. Push proyek ini ke GitHub, lalu import repositorinya di Vercel.
2. Buat database Redis di Upstash, lalu salin REST URL dan REST token-nya.
3. Di **Vercel → Project Settings → Environment Variables**, tambahkan:
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN`
4. Deploy ulang proyek.

Vercel menyajikan `index.html` dan menjalankan `api/game.js` sebagai serverless function. Data game bersama disimpan di Upstash Redis dan kedaluwarsa setelah 24 jam tanpa ada perubahan pada game. Jangan letakkan token Redis di kode frontend.

## Aturan kuis

- Setiap kuis berisi 11 soal: 10 soal pertama dinilai, soal ke-11 adalah soal jebakan tanpa poin.
- Jawaban benar pada 10 soal pertama mendapat maksimal 1.000 poin. Skor berkurang 30 poin per detik, hingga minimum 100 poin. Jawaban salah mendapat 0 poin.
- Ranking akhir hanya menghitung 10 soal pertama. Soal jebakan tidak mengubah skor atau ranking.
