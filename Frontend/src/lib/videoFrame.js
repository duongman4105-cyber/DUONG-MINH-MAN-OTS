// Reads the first frame of a video (server stream URL or a blob URL of a local file) into a JPEG blob.
export function captureVideoFrame(videoUrl, registerCancel) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    if (!String(videoUrl).startsWith("blob:")) video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let settled = false;
    const timeout = window.setTimeout(() => finish(new Error("Hết thời gian chờ đọc video.")), 20000);

    function finish(error, blob) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("error", onVideoError);
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (error) reject(error);
      else resolve(blob);
    }

    function onLoadedData() {
      try {
        if (!video.videoWidth || !video.videoHeight) {
          throw new Error("Video không cho biết kích thước khung hình.");
        }
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Trình duyệt không tạo được canvas để đọc khung hình.");
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (!blob) {
            finish(new Error("Trình duyệt không tạo được ảnh từ khung hình video."));
            return;
          }
          finish(null, blob);
        }, "image/jpeg", 0.92);
      } catch (error) {
        finish(new Error(`Không đọc được khung hình: ${error.message}`));
      }
    }

    function onVideoError() {
      finish(new Error("Trình duyệt không mở được video này."));
    }

    registerCancel?.(() => finish(new DOMException("Đã hủy đọc khung hình.", "AbortError")));
    video.addEventListener("loadeddata", onLoadedData, { once: true });
    video.addEventListener("error", onVideoError, { once: true });
    video.src = videoUrl;
    video.load();
  });
}

// Width and height of a video without decoding it fully.
export function readVideoSize(videoUrl) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "metadata";
    let settled = false;
    const timeout = window.setTimeout(() => done(new Error("Hết thời gian chờ đọc video.")), 15000);
    function done(error) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      const size = { width: video.videoWidth, height: video.videoHeight };
      video.removeAttribute("src");
      video.load();
      if (error) reject(error);
      else if (!size.width || !size.height) reject(new Error("Video không cho biết kích thước khung hình."));
      else resolve(size);
    }
    video.addEventListener("loadedmetadata", () => done(null), { once: true });
    video.addEventListener("error", () => done(new Error("Trình duyệt không mở được video này.")), { once: true });
    video.src = videoUrl;
  });
}
