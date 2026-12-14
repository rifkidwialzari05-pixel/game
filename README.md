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

Draft kuis disimpan otomatis, dan kuis yang sudah lengkap bisa disimpan ke daftar **Kuis tersimpan** untuk dibuka, diedit, atau dihapus nanti. Draft dan daftar kuis tersimpan berada di browser/perangkat yang sama, bukan disinkronkan ke perangkat lain. Sesi game aktif tetap disimpan di Upstash Redis; penyimpanan kuis lokal tidak menggantikan konfigurasi database tersebut.

## Aturan kuis

- Setiap kuis dimulai dengan 1 soal berpoin dan 1 soal jebakan tanpa poin. Tambahkan atau hapus soal berpoin sesuai kebutuhan; soal jebakan tetap berada di bagian akhir.
- Kuis memiliki 1–30 soal berpoin dan 1 soal jebakan.
- Jawaban benar pada soal berpoin mendapat maksimal 1.000 poin. Skor berkurang 30 poin per detik, hingga minimum 100 poin. Jawaban salah mendapat 0 poin.
- Ranking akhir hanya menghitung soal berpoin. Soal jebakan tidak mengubah skor atau ranking.
- Setiap soal berjalan selama 10 detik. Jawaban dikunci saat waktu habis dan game otomatis berpindah ke soal berikutnya, menampilkan hasil akhir, atau berhenti jika semua soal telah selesai.
- Pemain dapat mengganti pilihan jawaban sebelum waktu habis; pilihan terakhir yang dikirim menjadi jawaban final.
- Pemain memakai avatar otomatis berdasarkan nama, dan pilihan jawaban yang dipilih langsung tersorot di perangkatnya.
- Host dapat mengunggah satu gambar untuk soal jebakan. Tombol `Reset pemain` mengosongkan peserta dan status game tetapi mempertahankan judul serta pertanyaan.
- Saat soal aktif, layar host menampilkan jumlah pemain yang memilih setiap opsi. Tombol jawaban pada pemain diberi penanda “DIPILIH”, lalu berubah hijau untuk benar atau merah untuk salah.
- Tombol musik `♫` mengaktifkan atau mematikan backsound sintetis. Volume dapat diatur tanpa menyimpan atau mengunggah berkas musik.
