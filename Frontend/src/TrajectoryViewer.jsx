import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Camera,
  Car,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  Image as ImageIcon,
  LoaderCircle,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Search,
  Video,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  getAuthenticatedBlobUrl,
  getBatchDetails,
  getVehicleTrajectory,
  listTopologies,
  listVehicleTracks,
} from "./api.js";

const EMPTY_FILTERS = {
  batch_id: "",
  plate_text: "",
  global_id: "",
  vehicle_type: "",
  color: "",
  cam_id: "",
  minCameraCount: "2",
  match_method: "",
  start_time: "",
  end_time: "",
  mode: "active",
};
const VIDEO_TTL_MESSAGE = "Video gốc đã quá hạn lưu trữ 7 ngày hoặc không còn trên máy chủ";

function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(date);
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  if (hours) return `${hours} giờ ${minutes} phút`;
  if (minutes) return `${minutes} phút ${remainder} giây`;
  return `${remainder} giây`;
}

function displayScore(score) {
  return Number.isFinite(Number(score)) && score !== null
    ? Number(score).toFixed(2)
    : "—";
}

function colorName(color) {
  const names = {
    black: "Đen", white: "Trắng", silver: "Bạc", gray: "Xám", grey: "Xám",
    red: "Đỏ", blue: "Xanh dương", green: "Xanh lá", yellow: "Vàng",
    orange: "Cam", brown: "Nâu", purple: "Tím", pink: "Hồng",
    đen: "Đen", trắng: "Trắng", bạc: "Bạc", xám: "Xám", đỏ: "Đỏ",
    "xanh dương": "Xanh dương", "xanh lá": "Xanh lá", vàng: "Vàng",
  };
  return names[String(color || "").toLowerCase()] || color || "Chưa nhận diện";
}

function colorHex(color) {
  const colors = {
    black: "#343a40", white: "#f7f8fa", silver: "#b9c1cb", gray: "#737b86",
    grey: "#737b86", red: "#d94a4a", blue: "#3979cb", green: "#38966f",
    yellow: "#e9c64b", orange: "#e58b39", brown: "#885b42", purple: "#875ab2",
    pink: "#df8cab", đen: "#343a40", trắng: "#f7f8fa", bạc: "#b9c1cb",
    xám: "#737b86", đỏ: "#d94a4a", "xanh dương": "#3979cb",
    "xanh lá": "#38966f", vàng: "#e9c64b", cam: "#e58b39", nâu: "#885b42",
    tím: "#875ab2", hồng: "#df8cab",
  };
  return colors[String(color || "").toLowerCase()] || "#aab4c2";
}

function matchMethodName(method) {
  const labels = {
    vector: "Vector",
    mutual: "Chọn nhau",
    mutual_choice: "Chọn nhau",
    manual: "Người xác nhận",
    human: "Người xác nhận",
    plate: "Biển số giống",
    plate_match: "Biển số giống",
    single_camera: "Một camera",
  };
  return labels[String(method || "").toLowerCase()] || method || "—";
}

function firstCropsByCamera(track) {
  return track.events.slice().sort((left, right) => (
    String(left.cam_id || "").localeCompare(String(right.cam_id || ""), undefined, { numeric: true })
  )).slice(0, 3);
}

function overlapHasPair(overlap, cameraA, cameraB) {
  return (overlap || []).some((pair) => (
    pair.length === 2
    && pair.includes(cameraA)
    && pair.includes(cameraB)
  ));
}

function firstEventForCamera(events, cameraId) {
  return events.find((event) => event.cam_id === cameraId);
}

function cameraCoordinates(cameraIds, cameras) {
  const cameraMap = new Map(cameras.map((camera) => [camera.cam_id, camera]));
  const coordinates = cameraIds.map((cameraId) => {
    const camera = cameraMap.get(cameraId) || {};
    const latitude = Number(camera.latitude ?? camera.lat);
    const longitude = Number(camera.longitude ?? camera.lng ?? camera.lon);
    return {
      cameraId,
      camera,
      latitude,
      longitude,
      hasCoordinates: Number.isFinite(latitude) && Number.isFinite(longitude),
    };
  });
  const hasMapCoordinates = coordinates.length > 0
    && coordinates.every((item) => item.hasCoordinates);
  const positions = new Map();

  if (hasMapCoordinates) {
    const latitudes = coordinates.map((item) => item.latitude);
    const longitudes = coordinates.map((item) => item.longitude);
    const minLat = Math.min(...latitudes);
    const maxLat = Math.max(...latitudes);
    const minLon = Math.min(...longitudes);
    const maxLon = Math.max(...longitudes);
    coordinates.forEach((item) => {
      positions.set(item.cameraId, {
        x: 90 + ((item.longitude - minLon) / (maxLon - minLon || 1)) * 620,
        y: 55 + ((maxLat - item.latitude) / (maxLat - minLat || 1)) * 210,
      });
    });
    return { positions, hasMapCoordinates };
  }

  const columns = Math.min(4, Math.max(1, coordinates.length));
  coordinates.forEach((item, index) => {
    positions.set(item.cameraId, {
      x: 95 + (index % columns) * 205,
      y: 65 + Math.floor(index / columns) * 145,
    });
  });
  return { positions, hasMapCoordinates };
}

function EmptyTrajectory({ title, description }) {
  return (
    <div className="trajectory-empty">
      <div><Car size={22} /></div>
      <strong>{title}</strong>
      <span>{description}</span>
    </div>
  );
}

export default function TrajectoryViewer({ batches, cameras, initialPlateText = "", initialBatchId = "", initialGlobalId = "", onViewVideo, reloadKey }) {
  const [filters, setFilters] = useState({
    ...EMPTY_FILTERS,
    plate_text: initialPlateText,
    batch_id: initialBatchId,
    global_id: initialGlobalId,
  });
  const [appliedFilters, setAppliedFilters] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [activeRun, setActiveRun] = useState(null);
  const [activeMode, setActiveMode] = useState(null);
  const [selectedTrackKey, setSelectedTrackKey] = useState("");
  const [selectedTrack, setSelectedTrack] = useState(null);
  const [batchDetails, setBatchDetails] = useState(null);
  const [topology, setTopology] = useState(null);
  const [topologyError, setTopologyError] = useState("");
  const [selectedEventId, setSelectedEventId] = useState(null);
  const [cropUrls, setCropUrls] = useState({});
  const [cropErrors, setCropErrors] = useState({});
  const [cropEventId, setCropEventId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [trajectoryLoading, setTrajectoryLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [visualTab, setVisualTab] = useState("topology");
  const [zoom, setZoom] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [playbackIndex, setPlaybackIndex] = useState(0);
  const [videoError, setVideoError] = useState("");
  const [trackPage, setTrackPage] = useState(0);
  const [trackCropUrls, setTrackCropUrls] = useState({});
  const [trackCropErrors, setTrackCropErrors] = useState({});

  const selectedBatchId = appliedFilters?.batch_id || "";
  const trackFromList = tracks.find((track) => track.key === selectedTrackKey) || null;
  const displayTrack = selectedTrack || trackFromList;
  const events = displayTrack?.events || [];
  const eventSignature = events.map((event) => `${event.event_id}:${event.image_path || ""}`).join("|");
  const cameraIds = displayTrack?.camera_ids || [];
  const cameraPlaybackEvents = useMemo(
    () => cameraIds.map((cameraId) => firstEventForCamera(events, cameraId)).filter(Boolean),
    [cameraIds, events],
  );
  const mapData = useMemo(() => cameraCoordinates(cameraIds, cameras), [cameraIds, cameras]);
  const mapHeight = Math.max(260, Math.ceil(cameraIds.length / 4) * 145 + 110);
  const cropEvents = useMemo(
    () => events.filter((event) => Boolean(event.image_path)),
    [events],
  );
  const selectedCropEvent = events.find((event) => event.event_id === cropEventId) || null;
  const selectedCropIndex = cropEvents.findIndex((event) => event.event_id === cropEventId);
  const selectedCropUrl = cropUrls[cropEventId];
  const selectedCropError = cropErrors[cropEventId];
  const playbackDisabled = cameraPlaybackEvents.length <= 1;
  const batchJobsByCamera = useMemo(() => {
    const map = new Map();
    (batchDetails?.jobs || []).forEach((job) => map.set(job.camera_id, job));
    return map;
  }, [batchDetails]);

  useEffect(() => {
    if (!initialBatchId && batches.length && !batches.some((batch) => batch.batch_id === filters.batch_id)) {
      setFilters((current) => ({ ...current, batch_id: batches[0].batch_id }));
    }
  }, [batches, filters.batch_id, initialBatchId]);

  useEffect(() => {
    setFilters((current) => ({
      ...current,
      ...(initialBatchId ? { batch_id: initialBatchId } : {}),
      ...(initialGlobalId ? { global_id: initialGlobalId } : {}),
    }));
  }, [initialBatchId, initialGlobalId]);

  useEffect(() => {
    if (!selectedTrackKey || !appliedFilters) {
      setSelectedTrack(null);
      setBatchDetails(null);
      setTopology(null);
      setTopologyError("");
      return undefined;
    }
    let active = true;
    setTrajectoryLoading(true);
    setSelectedTrack(null);
    setBatchDetails(null);
    setTopology(null);
    setTopologyError("");
    setVideoError("");

    async function loadSelectedTrajectory() {
      try {
        const [trajectoryResult, batchResult] = await Promise.all([
          getVehicleTrajectory(appliedFilters, selectedTrackKey),
          getBatchDetails(appliedFilters.batch_id),
        ]);
        if (!active) return;
        if (!trajectoryResult.track) {
          setSelectedTrack(null);
          setError("Không tìm thấy chuỗi sự kiện cho phương tiện đã chọn.");
          return;
        }
        setSelectedTrack(trajectoryResult.track);
        setActiveRun(trajectoryResult.activeRun);
        setActiveMode(trajectoryResult.activeMode);
        setBatchDetails(batchResult);
        setSelectedEventId(trajectoryResult.track.events[0]?.event_id ?? null);
        setPlaybackIndex(0);

        if (batchResult.site_id && batchResult.topology_version_id) {
          try {
            const topologyResult = await listTopologies(batchResult.site_id);
            const matchingTopology = (topologyResult.data || []).find(
              (item) => item.id === batchResult.topology_version_id,
            );
            if (active) setTopology(matchingTopology || null);
          } catch (topologyLoadError) {
            if (active) {
              setTopology(null);
              setTopologyError(topologyLoadError.message);
            }
          }
        }
      } catch (loadError) {
        if (active) setError(loadError.message);
      } finally {
        if (active) setTrajectoryLoading(false);
      }
    }

    loadSelectedTrajectory();
    return () => { active = false; };
  }, [selectedTrackKey, appliedFilters]);

  useEffect(() => {
    if (!eventSignature) {
      setCropUrls({});
      setCropErrors({});
      setCropEventId(null);
      return undefined;
    }
    let active = true;
    const objectUrls = [];
    setCropUrls({});
    setCropErrors({});
    setCropEventId(null);

    events.forEach((event) => {
      if (!event.image_path) return;
      getAuthenticatedBlobUrl(event.image_path)
        .then((url) => {
          objectUrls.push(url);
          if (active) setCropUrls((current) => ({ ...current, [event.event_id]: url }));
          else URL.revokeObjectURL(url);
        })
        .catch((imageError) => {
          if (active) setCropErrors((current) => ({
            ...current,
            [event.event_id]: imageError.status === 404
              ? "Ảnh crop không còn trên máy chủ."
              : imageError.message,
          }));
        });
    });

    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [eventSignature]);

  const trackPageCount = Math.max(1, Math.ceil(tracks.length / 20));
  const visibleTracks = tracks.slice(trackPage * 20, (trackPage + 1) * 20);
  const trackCropSignature = visibleTracks.map((track) => (
    `${track.key}:${firstCropsByCamera(track).map((event) => `${event.event_id}:${event.image_path || ""}`).join(",")}`
  )).join("|");

  useEffect(() => {
    if (!trackCropSignature) {
      setTrackCropUrls({});
      return undefined;
    }
    let active = true;
    const objectUrls = [];
    setTrackCropUrls({});
    setTrackCropErrors({});
    visibleTracks.forEach((track) => {
      firstCropsByCamera(track).forEach((event) => {
        if (!event.image_path) return;
        getAuthenticatedBlobUrl(event.image_path).then((url) => {
          objectUrls.push(url);
          if (active) setTrackCropUrls((current) => ({ ...current, [event.event_id]: url }));
          else URL.revokeObjectURL(url);
        }).catch((imageError) => {
          if (active) setTrackCropErrors((current) => ({ ...current, [event.event_id]: imageError.message }));
        });
      });
    });
    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [trackCropSignature]);

  useEffect(() => {
    if (!playing) return undefined;
    if (playbackIndex >= cameraPlaybackEvents.length) {
      setPlaying(false);
      return undefined;
    }
    setSelectedEventId(cameraPlaybackEvents[playbackIndex]?.event_id ?? null);
    const timer = window.setTimeout(() => setPlaybackIndex((index) => index + 1), 1100);
    return () => window.clearTimeout(timer);
  }, [playing, playbackIndex, cameraPlaybackEvents]);

  useEffect(() => {
    if (!cropEventId) return undefined;
    function handleCropKeyDown(event) {
      if (event.key === "Escape") {
        setCropEventId(null);
      } else if (event.key === "ArrowLeft" && selectedCropIndex > 0) {
        event.preventDefault();
        const previousEvent = cropEvents[selectedCropIndex - 1];
        setCropEventId(previousEvent.event_id);
        setSelectedEventId(previousEvent.event_id);
      } else if (event.key === "ArrowRight" && selectedCropIndex >= 0 && selectedCropIndex < cropEvents.length - 1) {
        event.preventDefault();
        const nextEvent = cropEvents[selectedCropIndex + 1];
        setCropEventId(nextEvent.event_id);
        setSelectedEventId(nextEvent.event_id);
      }
    }
    window.addEventListener("keydown", handleCropKeyDown);
    return () => window.removeEventListener("keydown", handleCropKeyDown);
  }, [cropEventId, cropEvents, selectedCropIndex]);

  const search = useCallback(async (event, filterOverride) => {
    event?.preventDefault();
    const activeFilters = filterOverride || filters;
    if (!activeFilters.batch_id) {
      setError("Chọn Batch để tra cứu phương tiện và lộ trình.");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    setSelectedTrackKey("");
    setSelectedTrack(null);
    setBatchDetails(null);
    setTopology(null);
    setTopologyError("");
    setTracks([]);
    setActiveRun(null);
    setActiveMode(null);
    setPlaying(false);
    const queryFilters = {
      batch_id: activeFilters.batch_id,
      plate_text: activeFilters.plate_text.trim(),
      global_id: activeFilters.global_id.trim(),
      vehicle_type: activeFilters.vehicle_type,
      color: activeFilters.color,
      cam_id: activeFilters.cam_id,
      minCameraCount: Number(activeFilters.minCameraCount) || 1,
      match_method: activeFilters.match_method,
      start_time: activeFilters.start_time,
      end_time: activeFilters.end_time,
      mode: activeFilters.mode === "active" ? undefined : activeFilters.mode,
    };
    try {
      const result = await listVehicleTracks(queryFilters);
      setTracks(result.tracks);
      setTrackPage(0);
      setActiveRun(result.activeRun);
      setActiveMode(result.activeMode);
      setAppliedFilters(queryFilters);
      if (result.tracks.length) {
        setSelectedTrackKey(result.tracks[0].key);
      } else if (queryFilters.mode && result.activeMode !== queryFilters.mode) {
        setNotice(result.activeMode
          ? `Batch này đang có match-run chế độ ${result.activeMode}; không có dữ liệu active ở chế độ ${queryFilters.mode}.`
          : "Batch chưa có match-run active để lọc theo chế độ single/hybrid.");
      }
    } catch (searchError) {
      setError(searchError.message);
    } finally {
      setLoading(false);
    }
  }, [filters]);

  function clearFilters() {
    const cleared = {
      ...EMPTY_FILTERS,
      batch_id: filters.batch_id || batches[0]?.batch_id || "",
    };
    setFilters(cleared);
    search(null, cleared);
  }

  useEffect(() => {
    if (!reloadKey || !appliedFilters) return;
    let active = true;
    listVehicleTracks(appliedFilters).then((result) => {
      if (!active) return;
      setTracks(result.tracks);
      setActiveRun(result.activeRun);
      setActiveMode(result.activeMode);
      setTrackPage(0);
    }).catch((loadError) => {
      if (active) setError(loadError.message);
    });
    return () => { active = false; };
  }, [reloadKey]);

  useEffect(() => {
    setTrackPage((page) => Math.min(page, Math.max(0, trackPageCount - 1)));
  }, [trackPageCount]);

  function chooseTrack(trackKey) {
    setSelectedTrackKey(trackKey);
    setSelectedTrack(null);
    setPlaying(false);
    setVideoError("");
  }

  function chooseEvent(event) {
    setSelectedEventId(event.event_id);
    const cameraIndex = cameraPlaybackEvents.findIndex((item) => item.cam_id === event.cam_id);
    setPlaybackIndex(cameraIndex < 0 ? 0 : cameraIndex);
  }

  function openCropViewer(targetEvent) {
    if (!targetEvent) return;
    chooseEvent(targetEvent);
    setCropEventId(targetEvent.event_id);
  }

  function downloadCrop(targetEvent, url) {
    if (!targetEvent || !url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = `crop-${targetEvent.cam_id || "camera"}-${targetEvent.event_id}.jpg`;
    link.click();
  }

  function playTrajectory() {
    if (playbackDisabled) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    setPlaybackIndex(0);
    setPlaying(true);
  }

  function openEventVideo(event) {
    const job = batchJobsByCamera.get(event.cam_id);
    if (!job?.video_id) {
      setVideoError("Không tìm thấy video nguồn của camera này trong Batch.");
      return;
    }
    const eventTimestamp = Date.parse(event.timestamp);
    const videoStart = Date.parse(job.start_time);
    const offsetSeconds = Number.isFinite(eventTimestamp) && Number.isFinite(videoStart)
      ? Math.max(0, (eventTimestamp - videoStart) / 1000)
      : 0;
    setVideoError("");
    Promise.resolve(onViewVideo(job.video_id, offsetSeconds))
      .then((opened) => {
        if (opened && typeof opened === "object" && opened.ok === false) {
          setVideoError(opened.status === 404
            ? VIDEO_TTL_MESSAGE
            : opened.message || "Không thể lấy link phát video. Ảnh crop và dữ liệu truy vết vẫn được giữ nguyên.");
        } else if (opened === false) {
          setVideoError("Không thể lấy link phát video. Ảnh crop và dữ liệu truy vết vẫn được giữ nguyên.");
        }
      })
      .catch((openError) => setVideoError(openError.message));
  }

  function selectEventForCamera(cameraId) {
    const event = firstEventForCamera(events, cameraId);
    if (event) chooseEvent(event);
  }

  const graphWidth = Math.max(760, cameraIds.length * 160 + 100);
  const graphPositions = new Map(cameraIds.map((cameraId, index) => [
    cameraId,
    {
      x: cameraIds.length === 1 ? graphWidth / 2 : 65 + index * ((graphWidth - 130) / (cameraIds.length - 1)),
      y: index % 2 === 0 ? 105 : 155,
    },
  ]));
  const routeEdges = events.slice(0, -1).map((current, index) => {
    const next = events[index + 1];
    if (current.cam_id === next.cam_id) return null;
    const from = graphPositions.get(current.cam_id);
    const to = graphPositions.get(next.cam_id);
    if (!from || !to) return null;
    const travelSeconds = (Date.parse(next.timestamp) - Date.parse(current.t_end || current.timestamp)) / 1000;
    const scores = [current.match_score, next.match_score]
      .filter((score) => score !== null && Number.isFinite(Number(score)))
      .map(Number);
    const configuredRoute = (topology?.routes || []).find(
      (route) => route.from === current.cam_id && route.to === next.cam_id,
    );
    return {
      key: `${current.event_id}-${next.event_id}`,
      from,
      to,
      travelSeconds,
      score: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
      configuredRoute,
      allowOverlap: overlapHasPair(topology?.overlap, current.cam_id, next.cam_id),
    };
  }).filter(Boolean);

  const mapRoute = [];
  cameraIds.forEach((cameraId) => {
    const position = mapData.positions.get(cameraId);
    if (position) mapRoute.push({ cameraId, ...position });
  });

  return (
    <div className="trajectory-viewer">
      <div className="trajectory-page-heading">
        <div>
          <span className="eyebrow">TRUY VẾT ĐA CAMERA</span>
          <h1>Vẽ lộ trình phương tiện</h1>
          <p className="muted">Theo dõi chuỗi sự kiện, đặc điểm phương tiện và tuyến di chuyển qua các camera.</p>
          <small className="trajectory-run-note">Trajectory Viewer luôn hiển thị lộ trình theo match-run đang active</small>
        </div>
        {activeRun && <span className="trajectory-run-badge">Match run v{activeRun.run_version} · {activeMode || "unknown"}</span>}
      </div>

      <form className="panel trajectory-filter-panel" onSubmit={search}>
        <div className="panel-heading">
          <div><span className="panel-kicker">BỘ LỌC PHƯƠNG TIỆN</span><h2>Chọn Batch và điều kiện tra cứu</h2></div>
          <Search size={18} />
        </div>
        <div className="trajectory-filter-grid">
          <label>Batch
            <select onChange={(event) => setFilters({ ...filters, batch_id: event.target.value })} required value={filters.batch_id}>
              <option value="">Chọn Batch…</option>
              {batches.map((batch) => <option key={batch.batch_id} value={batch.batch_id}>{batch.name || batch.batch_id}</option>)}
            </select>
          </label>
          <label>Biển số OCR
            <input onChange={(event) => setFilters({ ...filters, plate_text: event.target.value })} placeholder="Nhập biển số" value={filters.plate_text} />
          </label>
          <label>Global ID
            <input onChange={(event) => setFilters({ ...filters, global_id: event.target.value })} placeholder="Nhập Global ID" value={filters.global_id} />
          </label>
          <label>Loại phương tiện
            <select onChange={(event) => setFilters({ ...filters, vehicle_type: event.target.value })} value={filters.vehicle_type}>
              <option value="">Tất cả loại xe</option>
              <option value="car">Ô tô</option>
              <option value="motorcycle">Xe máy</option>
              <option value="truck">Xe tải</option>
              <option value="bus">Xe buýt</option>
            </select>
          </label>
          <label>Màu xe
            <input onChange={(event) => setFilters({ ...filters, color: event.target.value })} placeholder="Ví dụ: trắng" value={filters.color} />
          </label>
          <label>Đi qua camera
            <select onChange={(event) => setFilters({ ...filters, cam_id: event.target.value })} value={filters.cam_id}>
              <option value="">Tất cả camera</option>
              {cameras.map((camera) => <option key={camera.cam_id} value={camera.cam_id}>{camera.cam_name || camera.cam_id}</option>)}
            </select>
          </label>
          <label>Số camera ≥
            <input max="50" min="1" onChange={(event) => setFilters({ ...filters, minCameraCount: event.target.value })} type="number" value={filters.minCameraCount} />
          </label>
          <label>Cách ghép
            <select onChange={(event) => setFilters({ ...filters, match_method: event.target.value })} value={filters.match_method}>
              <option value="">Tất cả</option>
              <option value="vector">Vector</option>
              <option value="mutual">Chọn nhau</option>
              <option value="manual">Người xác nhận</option>
              <option value="plate">Biển số giống</option>
              <option value="single_camera">Một camera</option>
            </select>
          </label>
          <label>Từ giờ
            <input onChange={(event) => setFilters({ ...filters, start_time: event.target.value })} type="datetime-local" value={filters.start_time} />
          </label>
          <label>Đến giờ
            <input onChange={(event) => setFilters({ ...filters, end_time: event.target.value })} type="datetime-local" value={filters.end_time} />
          </label>
          <label>Chế độ ghép
            <select onChange={(event) => setFilters({ ...filters, mode: event.target.value })} value={filters.mode}>
              <option value="active">Match run đang hoạt động</option>
              <option value="hybrid">Hybrid</option>
              <option value="single">Single</option>
            </select>
          </label>
        </div>
        <div className="trajectory-filter-actions">
          <button className="button button-primary trajectory-search-button" disabled={loading} type="submit">
            {loading ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />} Tra cứu
          </button>
          <button className="button button-secondary trajectory-search-button" disabled={loading} onClick={clearFilters} type="button">Xóa lọc</button>
        </div>
        {error && <div className="inline-error"><AlertCircle size={15} />{error}</div>}
        {notice && <div className="trajectory-info-notice"><AlertCircle size={15} />{notice}</div>}
      </form>

      {tracks.length > 0 && <div className="panel trajectory-selection-panel">
        <div className="trajectory-selection-heading"><div><strong>Phương tiện khớp bộ lọc</strong><span>{tracks.length} kết quả · 20 thẻ/trang</span></div>
          <div className="gallery-pagination">
            <button className="button button-secondary button-small" disabled={trackPage === 0} onClick={() => setTrackPage((page) => page - 1)} type="button">Trước</button>
            <span>Trang {trackPage + 1}/{trackPageCount}</span>
            <button className="button button-secondary button-small" disabled={trackPage + 1 >= trackPageCount} onClick={() => setTrackPage((page) => page + 1)} type="button">Sau</button>
          </div>
        </div>
        <div className="vehicle-track-grid">
          {visibleTracks.map((track) => (
            <button className={selectedTrackKey === track.key ? "vehicle-track-card selected" : "vehicle-track-card"} key={track.key} onClick={() => chooseTrack(track.key)} type="button">
              <span className="vehicle-track-card-heading"><strong>{track.global_id || track.vehicle_id || "Phương tiện"}</strong><span>{track.camera_count} camera</span></span>
              <span className="vehicle-track-meta">{track.plate_text || "Chưa nhận diện"} · {track.vehicle_type || "Chưa phân loại"}</span>
              <span className="vehicle-track-color"><i style={{ backgroundColor: colorHex(track.color) }} />{colorName(track.color)}</span>
              <span className="vehicle-track-meta">{matchMethodName(track.match_method)}</span>
              <span className="vehicle-track-crops">{firstCropsByCamera(track).map((event) => (
                <span key={event.event_id}>
                  {trackCropUrls[event.event_id] ? <img alt={`Crop ${event.cam_id}`} src={trackCropUrls[event.event_id]} /> : <i title={trackCropErrors[event.event_id] || "Đang tải ảnh crop"} />}
                  <small>{event.cam_id || "Camera"}</small>
                </span>
              ))}</span>
            </button>
          ))}
        </div>
      </div>}

      {trajectoryLoading && <div className="panel trajectory-loading"><LoaderCircle className="spin" size={20} /> Đang tải chuỗi sự kiện…</div>}
      {!loading && appliedFilters && tracks.length === 0 && (
        <div className="panel"><EmptyTrajectory title="Không tìm thấy phương tiện" description="Thử đổi Batch, biển số, Global ID, loại xe hoặc chế độ match." /></div>
      )}

      {displayTrack && <div className="trajectory-content">
        <section className="trajectory-summary-grid">
          <article className="trajectory-summary-card trajectory-id-card">
            <span>GLOBAL ID</span><strong>{displayTrack.global_id || "Chưa có Global ID"}</strong>
            <small>Batch {displayTrack.batch_id || "—"}</small>
            <small className="trajectory-mode-chip">Match Run · {activeMode || activeRun?.params?.mode || "unknown"}</small>
          </article>
          <article className="trajectory-summary-card">
            <span>BIỂN SỐ OCR</span><strong>{displayTrack.plate_text || "Chưa nhận diện"}</strong>
            <small>{displayTrack.plate_text ? "Kết quả nhận diện" : "Không đọc được biển số"}</small>
          </article>
          <article className="trajectory-summary-card">
            <span>LOẠI XE</span><strong>{displayTrack.vehicle_type || "Chưa phân loại"}</strong>
            <small><Camera size={13} /> {displayTrack.camera_count} camera đi qua</small>
          </article>
          <article className="trajectory-summary-card">
            <span>MÀU XE</span><strong className="trajectory-color-value"><i style={{ backgroundColor: colorHex(displayTrack.color) }} />{colorName(displayTrack.color)}</strong>
            <small>{displayTrack.color ? "Màu phổ biến nhất trong các sự kiện" : "Chưa nhận diện"}</small>
          </article>
          <article className="trajectory-summary-card">
            <span>THỜI GIAN HÀNH TRÌNH</span><strong>{formatDuration(displayTrack.duration_seconds)}</strong>
            <small><Clock3 size={13} /> {formatTime(displayTrack.start_time)} – {formatTime(displayTrack.end_time)}</small>
          </article>
          <article className="trajectory-summary-card trajectory-score-card">
            <span>ĐIỂM GHÉP TRUNG BÌNH</span><strong>{displayScore(displayTrack.average_score)}</strong>
            <small>{displayTrack.match_method || activeMode || "Chưa có điểm match"}</small>
          </article>
        </section>

        {displayTrack.camera_count <= 1 && <div className="trajectory-single-warning">
          <AlertCircle size={16} /> Phương tiện này chỉ xuất hiện ở một camera; không có tuyến liên camera để phát lại.
        </div>}

        <section className="panel trajectory-visual-panel">
          <div className="panel-heading trajectory-visual-heading">
            <div><span className="panel-kicker">BIỂU DIỄN LỘ TRÌNH</span><h2>{displayTrack.plate_text || displayTrack.global_id || "Phương tiện"}</h2></div>
            <div className="trajectory-visual-controls">
              <button className="button button-secondary button-small" disabled={playbackDisabled} onClick={playTrajectory} type="button">
                {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? "Tạm dừng" : "Phát lại lộ trình"}
              </button>
              <button aria-label="Thu nhỏ sơ đồ" className="icon-button" onClick={() => setZoom((value) => Math.max(.6, Number((value - .2).toFixed(1))))} type="button"><ZoomOut size={16} /></button>
              <span className="zoom-label">{Math.round(zoom * 100)}%</span>
              <button aria-label="Phóng to sơ đồ" className="icon-button" onClick={() => setZoom((value) => Math.min(2, Number((value + .2).toFixed(1))))} type="button"><ZoomIn size={16} /></button>
              <button aria-label="Đặt lại zoom" className="icon-button" onClick={() => setZoom(1)} type="button"><RotateCcw size={15} /></button>
            </div>
          </div>
          {videoError && <div className="trajectory-info-notice"><AlertCircle size={15} />{videoError}</div>}
          <div className="trajectory-tabs" role="tablist">
            <button aria-selected={visualTab === "topology"} className={visualTab === "topology" ? "trajectory-tab active" : "trajectory-tab"} onClick={() => setVisualTab("topology")} role="tab" type="button">Sơ đồ Node (Topology)</button>
            <button aria-selected={visualTab === "map"} className={visualTab === "map" ? "trajectory-tab active" : "trajectory-tab"} onClick={() => setVisualTab("map")} role="tab" type="button">Bản đồ Khu vực</button>
          </div>
          <div className="trajectory-visual-scroll">
            {visualTab === "topology" ? (
              cameraIds.length > 1 ? <svg
                className="trajectory-graph"
                height={260 * zoom}
                style={{ width: graphWidth * zoom, maxWidth: "none" }}
                viewBox={`0 0 ${graphWidth} 260`}
                xmlns="http://www.w3.org/2000/svg"
              >
                <defs><marker id="trajectory-arrow" markerHeight="8" markerWidth="8" orient="auto" refX="7" refY="4"><path d="M0,0 L8,4 L0,8 z" fill="#6c8fc1" /></marker></defs>
                {routeEdges.map((edge) => {
                  const midpointX = (edge.from.x + edge.to.x) / 2;
                  const midpointY = (edge.from.y + edge.to.y) / 2;
                  return <g key={edge.key}>
                    <line className={edge.configuredRoute ? "trajectory-edge" : "trajectory-edge trajectory-edge-unconfigured"} markerEnd="url(#trajectory-arrow)" x1={edge.from.x} x2={edge.to.x} y1={edge.from.y} y2={edge.to.y} />
                    <text className="trajectory-edge-label" textAnchor="middle" x={midpointX} y={midpointY - 20}>{edge.travelSeconds < 0 ? "Thấy cùng lúc (chồng thời gian)" : Number.isFinite(edge.travelSeconds) ? `${edge.travelSeconds.toFixed(1)}s` : "—"}</text>
                    <text className="trajectory-edge-score" textAnchor="middle" x={midpointX} y={midpointY - 5}>score {displayScore(edge.score)}</text>
                    <text className="trajectory-edge-route" textAnchor="middle" x={midpointX} y={midpointY + 11}>
                      {edge.configuredRoute ? `${edge.configuredRoute.min_s}–${edge.configuredRoute.max_s}s giới hạn` : "chưa cấu hình tuyến"}
                    </text>
                    {edge.allowOverlap && <g className="overlap-tag" transform={`translate(${midpointX - 47},${midpointY + 21})`}><rect height="18" rx="8" width="94" /><text textAnchor="middle" x="47" y="12">Vùng nhìn chồng lấn</text></g>}
                  </g>;
                })}
                {cameraIds.map((cameraId, index) => {
                  const position = graphPositions.get(cameraId);
                  const active = events.some((item) => item.event_id === selectedEventId && item.cam_id === cameraId);
                  const camera = cameras.find((item) => item.cam_id === cameraId);
                  return <g className={active ? "trajectory-node selected" : "trajectory-node"} key={cameraId} onClick={() => selectEventForCamera(cameraId)} role="button" tabIndex="0">
                    <circle cx={position.x} cy={position.y} r="23" />
                    <text className="trajectory-node-number" textAnchor="middle" x={position.x} y={position.y + 5}>{index + 1}</text>
                    <text className="trajectory-node-name" textAnchor="middle" x={position.x} y={position.y + 43}>{camera?.cam_name || cameraId}</text>
                    <text className="trajectory-node-time" textAnchor="middle" x={position.x} y={position.y + 59}>{formatTime(firstEventForCamera(events, cameraId)?.timestamp)}</text>
                  </g>;
                })}
              </svg> : <EmptyTrajectory title="Single-cam" description="Sơ đồ node cần ít nhất hai camera trong chuỗi." />
            ) : cameraIds.length ? <svg
              className="trajectory-map"
              height={mapHeight * zoom}
              style={{ width: 800 * zoom, maxWidth: "none" }}
              viewBox={`0 0 800 ${mapHeight}`}
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs><marker id="map-arrow" markerHeight="8" markerWidth="8" orient="auto" refX="7" refY="4"><path d="M0,0 L8,4 L0,8 z" fill="#e65100" /></marker></defs>
              <path className="trajectory-map-route" d={mapRoute.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ")} markerEnd="url(#map-arrow)" />
              {mapRoute.map((point, index) => {
                const active = events.some((item) => item.event_id === selectedEventId && item.cam_id === point.cameraId);
                const camera = cameras.find((item) => item.cam_id === point.cameraId);
                return <g className={active ? "map-pin selected" : "map-pin"} key={point.cameraId} onClick={() => selectEventForCamera(point.cameraId)} role="button" tabIndex="0">
                  <circle cx={point.x} cy={point.y} r="17" />
                  <text textAnchor="middle" x={point.x} y={point.y + 5}>{index + 1}</text>
                  <text className="map-pin-name" textAnchor="middle" x={point.x} y={point.y + 34}>{camera?.cam_name || point.cameraId}</text>
                </g>;
              })}
            </svg> : <EmptyTrajectory title="Chưa có camera" description="Không thể dựng bản đồ cho chuỗi rỗng." />}
          </div>
          {visualTab === "map" && <div className="map-coordinate-note">
            <MapPin size={13} /> {mapData.hasMapCoordinates ? "Đang dùng tọa độ camera trong dữ liệu." : "Camera chưa có tọa độ bản đồ; vị trí được dàn theo lưới thứ tự tuyến."}
          </div>}
          {visualTab === "topology" && topologyError && <div className="trajectory-info-notice"><AlertCircle size={13} /> Không tải được cấu hình Topology: {topologyError}</div>}
          {visualTab === "topology" && !topology && !topologyError && <div className="map-coordinate-note">
            <AlertCircle size={13} /> Batch chưa gắn phiên bản Topology; chưa khai báo vùng nhìn chồng giữa các camera.
          </div>}
          <div className="trajectory-legend">
            <span><i className="legend-node" /> Camera / node</span><span><i className="legend-overlap" /> Cặp camera overlap từ Topology</span>
            <span>Zoom: {Math.round(zoom * 100)}%</span>
          </div>
        </section>

        <section className="panel trajectory-events-panel">
          <div className="panel-heading">
            <div><span className="panel-kicker">UTC+7 · CHI TIẾT THEO CAMERA</span><h2>Danh sách sự kiện truy vết <span className="count-chip">{events.length}</span></h2></div>
            <div className="trajectory-events-heading-actions">
              <button
                className="button button-secondary button-small"
                disabled={!cropEvents.length}
                onClick={() => openCropViewer(cropEvents.find((item) => item.event_id === selectedEventId) || cropEvents[0])}
                type="button"
              >
                <ImageIcon size={14} /> Xem ảnh crops ({cropEvents.length})
              </button>
            </div>
          </div>
          {events.length ? <div className="table-scroll">
            <table className="trajectory-events-table">
              <thead><tr><th>Thời gian (UTC+7)</th><th>Camera</th><th>Biển số OCR</th><th>Loại xe</th><th>Màu xe</th><th>Match score</th><th>Ảnh / Video</th></tr></thead>
              <tbody>{events.map((event, index) => {
                const hasImagePath = Boolean(event.image_path);
                const cropUrl = cropUrls[event.event_id];
                const cropError = cropErrors[event.event_id];
                return (
                  <tr className={event.event_id === selectedEventId ? "trajectory-event-selected" : ""} key={event.event_id} onClick={() => chooseEvent(event)}>
                    <td><span className="trajectory-sequence">{index + 1}</span>{formatTime(event.timestamp)}</td>
                    <td><strong>{event.cam_name || event.cam_id || "Camera không rõ"}</strong><small>{event.cam_id || "—"}</small></td>
                    <td>{event.plate_text || "Chưa nhận diện"}</td>
                    <td>{event.vehicle_type || "—"}</td>
                    <td><span className="trajectory-color-value"><i style={{ backgroundColor: colorHex(event.color) }} />{colorName(event.color)}</span></td>
                    <td>{displayScore(event.match_score)}</td>
                    <td><div className="trajectory-event-actions">
                      <button
                        aria-label={`Phóng to ảnh crop ${event.cam_id || ""}`}
                        className="trajectory-inline-crop"
                        disabled={!cropUrl}
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          openCropViewer(event);
                        }}
                        title={cropUrl ? "Bấm để phóng to ảnh crop" : (cropError || (hasImagePath ? "Đang tải ảnh crop…" : "Không có ảnh crop"))}
                        type="button"
                      >
                        {cropUrl ? (
                          <>
                            <img alt={`Crop ${event.cam_id || ""}`} src={cropUrl} />
                            <span className="trajectory-inline-crop-zoom"><ZoomIn size={12} /></span>
                          </>
                        ) : (
                          <span>{!hasImagePath ? "Không có" : cropError ? "Ảnh lỗi" : "Đang tải"}</span>
                        )}
                      </button>
                      <button
                        className="button button-secondary button-small"
                        disabled={!hasImagePath || (!cropUrl && Boolean(cropError))}
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          openCropViewer(event);
                        }}
                        title={cropError || (!hasImagePath ? "Sự kiện này không có ảnh crop" : "Xem ảnh crop phóng to")}
                        type="button"
                      >
                        <ImageIcon size={13} /> Xem ảnh
                      </button>
                      <button className="button button-secondary button-small" onClick={(clickEvent) => {
                        clickEvent.stopPropagation();
                        openEventVideo(event);
                      }} type="button"><Video size={13} /> Xem video</button>
                    </div>
                      {cropError && <small className="crop-inline-error">{cropError}</small>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div> : <EmptyTrajectory title="Chưa có sự kiện trong lộ trình" description="Thay đổi bộ lọc hoặc chọn phương tiện khác." />}
        </section>
      </div>}

      {cropEventId && <div className="trajectory-modal-backdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget) setCropEventId(null);
      }}>
        <section aria-label="Ảnh crop sự kiện" aria-modal="true" className="trajectory-crop-modal" role="dialog">
          <div className="trajectory-crop-heading">
            <div className="trajectory-crop-title">
              <strong>Ảnh crop · {selectedCropEvent?.cam_name || selectedCropEvent?.cam_id || "Camera"}</strong>
              {selectedCropIndex >= 0 && <span className="count-chip">{selectedCropIndex + 1}/{cropEvents.length}</span>}
            </div>
            <button aria-label="Đóng ảnh crop" className="icon-button" onClick={() => setCropEventId(null)} type="button"><X size={18} /></button>
          </div>
          <div className="trajectory-crop-stage">
            {cropEvents.length > 1 && (
              <button
                aria-label="Ảnh crop trước"
                className="icon-button trajectory-crop-nav"
                disabled={selectedCropIndex <= 0}
                onClick={() => openCropViewer(cropEvents[selectedCropIndex - 1])}
                type="button"
              >
                <ChevronLeft size={18} />
              </button>
            )}
            <div className="trajectory-crop-frame">
              {selectedCropUrl ? (
                <img alt={`Crop sự kiện ${cropEventId}`} src={selectedCropUrl} />
              ) : selectedCropError ? (
                <div className="trajectory-crop-error"><AlertCircle size={18} /><span>{selectedCropError}</span></div>
              ) : (
                <div className="admin-loading"><LoaderCircle className="spin" size={18} /> Đang tải ảnh crop…</div>
              )}
            </div>
            {cropEvents.length > 1 && (
              <button
                aria-label="Ảnh crop tiếp theo"
                className="icon-button trajectory-crop-nav"
                disabled={selectedCropIndex < 0 || selectedCropIndex >= cropEvents.length - 1}
                onClick={() => openCropViewer(cropEvents[selectedCropIndex + 1])}
                type="button"
              >
                <ChevronRight size={18} />
              </button>
            )}
          </div>
          <div className="trajectory-crop-footer">
            <div className="trajectory-crop-meta">
              <span>{formatTime(selectedCropEvent?.timestamp)}</span>
              <span>Biển số: <strong>{selectedCropEvent?.plate_text || "Chưa nhận diện"}</strong></span>
              <span>Loại xe: <strong>{selectedCropEvent?.vehicle_type || "—"}</strong></span>
              <span className="trajectory-color-value"><i style={{ backgroundColor: colorHex(selectedCropEvent?.color) }} />{colorName(selectedCropEvent?.color)}</span>
              <span>Score: <strong>{displayScore(selectedCropEvent?.match_score)}</strong></span>
            </div>
            <div className="trajectory-crop-actions">
              <button
                className="button button-secondary button-small"
                disabled={!selectedCropUrl}
                onClick={() => downloadCrop(selectedCropEvent, selectedCropUrl)}
                type="button"
              >
                <Download size={13} /> Tải ảnh
              </button>
              <button
                className="button button-primary button-small"
                disabled={!selectedCropEvent}
                onClick={() => {
                  const target = selectedCropEvent;
                  setCropEventId(null);
                  openEventVideo(target);
                }}
                type="button"
              >
                <Video size={13} /> Xem video
              </button>
            </div>
          </div>
          {cropEvents.length > 1 && (
            <div className="trajectory-crop-strip" role="list">
              {cropEvents.map((item, idx) => (
                <button
                  aria-current={item.event_id === cropEventId ? "true" : undefined}
                  className={item.event_id === cropEventId ? "trajectory-crop-thumb active" : "trajectory-crop-thumb"}
                  key={item.event_id}
                  onClick={() => openCropViewer(item)}
                  type="button"
                >
                  {cropUrls[item.event_id] ? (
                    <img alt={`Crop ${item.cam_id || ""}`} src={cropUrls[item.event_id]} />
                  ) : (
                    <span>{cropErrors[item.event_id] ? "Lỗi" : "…"}</span>
                  )}
                  <small>#{idx + 1} · {item.cam_id || "Cam"}</small>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>}
    </div>
  );
}
