const WAQI_TOKEN = "demo";
const CACHE_TTL_MS = 10 * 60 * 1000;
let forecastChartInstance = null;
let searchDebounceTimer = null;
let searchAbortController = null;
let currentCityData = null;

const weatherCodes = {
  0: { desc: "Cerah", icon: "☀️" },
  1: { desc: "Cerah Berawan", icon: "🌤️" },
  2: { desc: "Berawan", icon: "⛅" },
  3: { desc: "Sangat Berawan", icon: "☁️" },
  45: { desc: "Kabut", icon: "🌫️" },
  51: { desc: "Gerimis Ringan", icon: "🌦️" },
  61: { desc: "Hujan Ringan", icon: "🌧️" },
  63: { desc: "Hujan Sedang", icon: "🌧️" },
  65: { desc: "Hujan Lebat", icon: "🌧️" },
  80: { desc: "Hujan Lokal", icon: "🌦️" },
  95: { desc: "Badai Petir", icon: "🌩️" },
};

const themeToggle = document.getElementById("themeToggle");
const geoBtn = document.getElementById("geoBtn");
const cityInput = document.getElementById("cityInput");
const searchResults = document.getElementById("searchResults");
const statusMessage = document.getElementById("statusMessage");
const statusText = document.getElementById("statusText");
const dashboard = document.getElementById("dashboard");
const weatherAlert = document.getElementById("weatherAlert");
const bookmarkBtn = document.getElementById("bookmarkBtn");
const favoritesList = document.getElementById("favoritesList");

lucide.createIcons();

document.addEventListener("DOMContentLoaded", () => {
  renderFavorites();
  getUserLocation();
});

themeToggle.addEventListener("click", () => {
  document.documentElement.classList.toggle("dark");
  updateChartColors();
});

cityInput.addEventListener("input", (e) => {
  const query = e.target.value.trim();
  clearTimeout(searchDebounceTimer);

  if (query.length < 2) {
    searchResults.classList.add("hidden");
    return;
  }

  searchDebounceTimer = setTimeout(() => {
    searchLocations(query);
  }, 300);
});

document.addEventListener("click", (e) => {
  if (!cityInput.contains(e.target) && !searchResults.contains(e.target)) {
    searchResults.classList.add("hidden");
  }
});

geoBtn.addEventListener("click", getUserLocation);

async function searchLocations(query) {
  // Batalkan request geocoding sebelumnya jika pengguna masih mengetik
  if (searchAbortController) searchAbortController.abort();
  searchAbortController = new AbortController();

  try {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=id&format=json`,
      { signal: searchAbortController.signal },
    );
    const data = await res.json();

    searchResults.innerHTML = "";
    if (!data.results || data.results.length === 0) {
      searchResults.classList.add("hidden");
      return;
    }

    data.results.forEach((item) => {
      const li = document.createElement("li");
      li.className =
        "p-3 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition text-sm flex flex-col";
      const adminRegion = [item.admin1, item.country]
        .filter(Boolean)
        .join(", ");

      li.innerHTML = `
                <span class="font-semibold text-slate-800 dark:text-slate-100">${escapeHtml(item.name)}</span>
                <span class="text-xs text-slate-400">${escapeHtml(adminRegion || "Wilayah Umum")}</span>
            `;

      li.addEventListener("click", () => {
        cityInput.value = item.name;
        searchResults.classList.add("hidden");
        fetchWeatherDataWithCache(
          item.latitude,
          item.longitude,
          item.name,
          adminRegion,
        );
      });

      searchResults.appendChild(li);
    });

    searchResults.classList.remove("hidden");
  } catch (err) {
    if (err.name !== "AbortError") {
      console.error("Search Error:", err);
    }
  }
}

function getUserLocation() {
  showStatus("Mendapatkan lokasi perangkat...");
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        fetchWeatherDataWithCache(
          pos.coords.latitude,
          pos.coords.longitude,
          "Lokasi Saya",
          "GPS",
        ),
      () => showStatus("Gagal mengakses GPS. Cari lokasi secara manual.", true),
    );
  } else {
    showStatus("Geolokasi tidak didukung browser ini.", true);
  }
}

async function fetchWeatherDataWithCache(lat, lon, locationName, regionName) {
  const cacheKey = `cuaca_${lat.toFixed(2)}_${lon.toFixed(2)}`;
  const cachedData = sessionStorage.getItem(cacheKey);

  if (cachedData) {
    const { timestamp, weather, aqi } = JSON.parse(cachedData);
    if (Date.now() - timestamp < CACHE_TTL_MS) {
      currentCityData = { lat, lon, name: locationName, region: regionName };
      renderDashboard(weather, aqi, locationName, regionName);
      hideStatus();
      return;
    }
  }

  showStatus(`Memuat data cuaca untuk ${locationName}...`);
  try {
    const weatherUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,weather_code,precipitation_probability,visibility` +
      `&hourly=temperature_2m,weather_code,precipitation_probability` +
      `&daily=temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,uv_index_max,precipitation_probability_max&timezone=auto`;

    const waqiUrl = `https://api.waqi.info/feed/geo:${lat};${lon}/?token=${WAQI_TOKEN}`;

    const [weatherRes, waqiRes] = await Promise.all([
      fetch(weatherUrl),
      fetch(waqiUrl),
    ]);

    const weatherData = await weatherRes.json();
    const waqiData = await waqiRes.json();

    let processedAqi = null;

    if (waqiData.status === "ok" && waqiData.data) {
      const iaqi = waqiData.data.iaqi || {};
      processedAqi = {
        source: "Stasiun Darat",
        station: waqiData.data.city?.name || "Terdekat",
        value: waqiData.data.aqi,
        pm25: iaqi.pm25?.v ?? "--",
        pm10: iaqi.pm10?.v ?? "--",
        o3: iaqi.o3?.v ?? "--",
        no2: iaqi.no2?.v ?? "--",
      };
    } else {
      const openMeteoAqiUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=european_aqi,pm10,pm2_5,ozone,nitrogen_dioxide&timezone=auto`;
      const fallbackAqiRes = await fetch(openMeteoAqiUrl);
      const fallbackAqiData = await fallbackAqiRes.json();
      const curr = fallbackAqiData.current || {};

      processedAqi = {
        source: "Model Satelit",
        station: "Estimasi Regional",
        value: curr.european_aqi ?? "--",
        pm25: curr.pm2_5 ?? "--",
        pm10: curr.pm10 ?? "--",
        o3: curr.ozone ?? "--",
        no2: curr.nitrogen_dioxide ?? "--",
      };
    }

    sessionStorage.setItem(
      cacheKey,
      JSON.stringify({
        timestamp: Date.now(),
        weather: weatherData,
        aqi: processedAqi,
      }),
    );

    currentCityData = { lat, lon, name: locationName, region: regionName };
    renderDashboard(weatherData, processedAqi, locationName, regionName);
    hideStatus();
  } catch (err) {
    console.error(err);
    showStatus("Gagal mengambil data dari server.", true);
  }
}

function renderDashboard(weather, aqi, locationName, regionName) {
  const current = weather.current;
  const daily = weather.daily;
  const code = current.weather_code;
  const weatherInfo = weatherCodes[code] || {
    desc: "Tidak diketahui",
    icon: "🌡️",
  };

  document.getElementById("cityName").textContent = locationName;
  document.getElementById("regionInfo").textContent = regionName || "Wilayah";
  document.getElementById("temp").textContent = Math.round(
    current.temperature_2m,
  );
  document.getElementById("weatherDesc").textContent = weatherInfo.desc;
  document.getElementById("weatherIcon").textContent = weatherInfo.icon;

  document.getElementById("humidity").textContent =
    `${current.relative_humidity_2m}%`;
  document.getElementById("windSpeed").textContent =
    `${current.wind_speed_10m} km/h`;
  document.getElementById("pop").textContent =
    `${current.precipitation_probability ?? 0}%`;
  document.getElementById("visibility").textContent =
    `${(current.visibility / 1000).toFixed(1)} km`;

  document.getElementById("uvIndex").textContent =
    `${daily.uv_index_max[0]} (${getUVDescription(daily.uv_index_max[0])})`;
  document.getElementById("sunrise").textContent = formatTime(daily.sunrise[0]);
  document.getElementById("sunset").textContent = formatTime(daily.sunset[0]);

  document.getElementById("aqiValue").textContent = aqi.value ?? "--";
  document.getElementById("aqiStationName").textContent =
    `Sumber: ${aqi.station}`;
  document.getElementById("aqiSourceBadge").textContent = aqi.source;
  document.getElementById("pm25").textContent = aqi.pm25;
  document.getElementById("pm10").textContent = aqi.pm10;
  document.getElementById("o3").textContent = aqi.o3;
  document.getElementById("no2").textContent = aqi.no2;
  updateAQIBadge(aqi.value);

  checkExtremeAlerts(
    current.precipitation_probability,
    daily.uv_index_max[0],
    aqi.value,
  );
  renderRecommendations(
    current.precipitation_probability,
    daily.uv_index_max[0],
    aqi.value,
  );
  updateBookmarkState();

  renderHourlyForecast(weather.hourly);
  renderChart(daily);
}

function checkExtremeAlerts(pop, uv, aqi) {
  const alerts = [];
  if (pop > 70)
    alerts.push(
      "Potensi hujan sangat tinggi hari ini. Siapkan payung/jas hujan.",
    );
  if (uv >= 8)
    alerts.push(
      "Sinar UV dalam kategori sangat tinggi/ekstrem. Batasi paparan matahari langsung.",
    );
  if (typeof aqi === "number" && aqi > 100)
    alerts.push(
      "Kualitas udara kurang sehat. Disarankan memakai masker di luar rumah.",
    );

  if (alerts.length > 0) {
    document.getElementById("alertTitle").textContent =
      "Peringatan Dini Lingkungan";
    document.getElementById("alertBody").textContent = alerts.join(" ");
    weatherAlert.classList.remove("hidden");
  } else {
    weatherAlert.classList.add("hidden");
  }
}

function renderRecommendations(pop, uv, aqi) {
  const list = document.getElementById("recommendationList");
  list.innerHTML = "";

  const recs = [
    {
      icon: pop > 50 ? "☔" : "🌤️",
      title: "Perlengkapan",
      desc: pop > 50 ? "Bawa Payung" : "Cukup Ringan",
    },
    {
      icon: uv >= 6 ? "🧴" : "🕶️",
      title: "Proteksi Kulit",
      desc: uv >= 6 ? "Pakai Sunscreen" : "Aman / Kacamata",
    },
    {
      icon: typeof aqi === "number" && aqi > 100 ? "😷" : "🏃‍♂️",
      title: "Aktivitas Luar",
      desc:
        typeof aqi === "number" && aqi > 100
          ? "Gunakan Masker"
          : "Aman Berolahraga",
    },
  ];

  recs.forEach((r) => {
    const div = document.createElement("div");
    div.className =
      "bg-slate-50 dark:bg-slate-700/40 p-2.5 rounded-xl border border-slate-100 dark:border-slate-700 flex flex-col items-center justify-center";
    div.innerHTML = `
            <span class="text-xl mb-1">${r.icon}</span>
            <span class="font-semibold text-[11px] text-slate-700 dark:text-slate-200">${r.title}</span>
            <span class="text-[10px] text-slate-400 mt-0.5">${r.desc}</span>
        `;
    list.appendChild(div);
  });
}

function getFavorites() {
  return JSON.parse(localStorage.getItem("fav_cities") || "[]");
}

function renderFavorites() {
  const favs = getFavorites();
  favoritesList.innerHTML = "";

  if (favs.length === 0) {
    favoritesList.innerHTML = `<span class="italic text-slate-400">Belum ada kota disimpan</span>`;
    return;
  }

  favs.forEach((item) => {
    const wrapper = document.createElement("div");
    wrapper.className =
      "inline-flex items-center rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0 text-xs shadow-sm";

    const btn = document.createElement("button");
    btn.className =
      "px-2.5 py-1 hover:bg-slate-100 dark:hover:bg-slate-700 transition text-slate-700 dark:text-slate-300 font-medium";
    btn.textContent = item.name;
    btn.addEventListener("click", () =>
      fetchWeatherDataWithCache(item.lat, item.lon, item.name, item.region),
    );

    const removeBtn = document.createElement("button");
    removeBtn.className =
      "px-1.5 py-1 text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-700 transition border-l border-slate-200 dark:border-slate-700";
    removeBtn.innerHTML = "✕";
    removeBtn.title = "Hapus dari favorit";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeFavorite(item.name);
    });

    wrapper.appendChild(btn);
    wrapper.appendChild(removeBtn);
    favoritesList.appendChild(wrapper);
  });
}

function removeFavorite(cityName) {
  let favs = getFavorites().filter((f) => f.name !== cityName);
  localStorage.setItem("fav_cities", JSON.stringify(favs));
  updateBookmarkState();
  renderFavorites();
}

bookmarkBtn.addEventListener("click", () => {
  if (!currentCityData) return;

  let favs = getFavorites();
  const exists = favs.some((f) => f.name === currentCityData.name);

  if (exists) {
    favs = favs.filter((f) => f.name !== currentCityData.name);
  } else {
    favs.push(currentCityData);
  }

  localStorage.setItem("fav_cities", JSON.stringify(favs));
  updateBookmarkState();
  renderFavorites();
});

function updateBookmarkState() {
  if (!currentCityData) return;
  const favs = getFavorites();
  const isFav = favs.some((f) => f.name === currentCityData.name);

  bookmarkBtn.className = isFav
    ? "text-amber-400 transition"
    : "text-slate-300 hover:text-amber-400 transition";
}

function renderHourlyForecast(hourly) {
  const container = document.getElementById("hourlyContainer");
  container.innerHTML = "";

  const now = new Date();
  const currentHourIndex = hourly.time.findIndex((t) => new Date(t) >= now);
  const startIndex = currentHourIndex !== -1 ? currentHourIndex : 0;

  for (let i = startIndex; i < startIndex + 24; i += 3) {
    if (!hourly.time[i]) break;

    const date = new Date(hourly.time[i]);
    const hourStr = date.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const temp = Math.round(hourly.temperature_2m[i]);
    const code = hourly.weather_code[i];
    const icon = (weatherCodes[code] || {}).icon || "🌡️";
    const pop = hourly.precipitation_probability[i] || 0;

    const card = document.createElement("div");
    card.className =
      "flex-shrink-0 w-24 bg-slate-50 dark:bg-slate-700/50 p-3 rounded-xl text-center flex flex-col items-center justify-between border border-slate-100 dark:border-slate-700";
    card.innerHTML = `
            <span class="text-xs text-slate-400 font-medium">${hourStr}</span>
            <span class="text-3xl my-2">${icon}</span>
            <span class="font-bold text-base">${temp}°C</span>
            <span class="text-[10px] text-blue-500 mt-1">💧 ${pop}%</span>
        `;
    container.appendChild(card);
  }
}

function renderChart(daily) {
  const canvas = document.getElementById("forecastChart");
  const ctx = canvas.getContext("2d");

  const labels = daily.time.map((d) => {
    const dateObj = new Date(d);
    return dateObj.toLocaleDateString("id-ID", {
      weekday: "short",
      day: "numeric",
    });
  });

  const isDark = document.documentElement.classList.contains("dark");
  const textColor = isDark ? "#94a3b8" : "#64748b";
  const gridColor = isDark ? "#334155" : "#f1f5f9";

  // Gradasi Warna Dinamis
  const gradientRed = ctx.createLinearGradient(0, 0, 0, 300);
  gradientRed.addColorStop(0, "rgba(239, 68, 68, 0.4)");
  gradientRed.addColorStop(1, "rgba(239, 68, 68, 0.0)");

  const gradientBlue = ctx.createLinearGradient(0, 0, 0, 300);
  gradientBlue.addColorStop(0, "rgba(59, 130, 246, 0.3)");
  gradientBlue.addColorStop(1, "rgba(59, 130, 246, 0.0)");

  if (forecastChartInstance) forecastChartInstance.destroy();

  forecastChartInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels: labels,
      datasets: [
        {
          type: "bar",
          label: "Peluang Hujan (%)",
          data: daily.precipitation_probability_max,
          backgroundColor: isDark
            ? "rgba(56, 189, 248, 0.25)"
            : "rgba(56, 189, 248, 0.35)",
          hoverBackgroundColor: isDark
            ? "rgba(56, 189, 248, 0.45)"
            : "rgba(56, 189, 248, 0.55)",
          borderRadius: 8,
          borderSkipped: false,
          barThickness: 20,
          yAxisID: "yRain",
        },
        {
          type: "line",
          label: "Suhu Max (°C)",
          data: daily.temperature_2m_max,
          borderColor: "#ef4444",
          borderWidth: 3,
          backgroundColor: gradientRed,
          fill: true,
          tension: 0.4,
          pointBackgroundColor: "#ef4444",
          pointBorderColor: "#ffffff",
          pointBorderWidth: 2,
          pointRadius: 4,
          pointHoverRadius: 7,
          pointHoverBackgroundColor: "#ef4444",
          pointHoverBorderWidth: 3,
          yAxisID: "yTemp",
        },
        {
          type: "line",
          label: "Suhu Min (°C)",
          data: daily.temperature_2m_min,
          borderColor: "#3b82f6",
          borderWidth: 3,
          backgroundColor: gradientBlue,
          fill: true,
          tension: 0.4,
          pointBackgroundColor: "#3b82f6",
          pointBorderColor: "#ffffff",
          pointBorderWidth: 2,
          pointRadius: 4,
          pointHoverRadius: 7,
          pointHoverBackgroundColor: "#3b82f6",
          pointHoverBorderWidth: 3,
          yAxisID: "yTemp",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: "index",
        intersect: false,
      },
      plugins: {
        legend: {
          display: false,
        },
        tooltip: {
          backgroundColor: isDark ? "#1e293b" : "#ffffff",
          titleColor: isDark ? "#f8fafc" : "#0f172a",
          bodyColor: isDark ? "#cbd5e1" : "#334155",
          borderColor: isDark ? "#334155" : "#e2e8f0",
          borderWidth: 1,
          padding: 12,
          boxPadding: 6,
          usePointStyle: true,
          callbacks: {
            label: function (context) {
              let label = context.dataset.label || "";
              if (label) label += ": ";
              if (context.parsed.y !== null) {
                label +=
                  context.parsed.y +
                  (context.dataset.yAxisID === "yRain" ? "%" : "°C");
              }
              return label;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: {
            color: textColor,
            font: { family: "sans-serif", size: 11, weight: "500" },
          },
          grid: { display: false },
        },
        yTemp: {
          type: "linear",
          display: true,
          position: "left",
          title: {
            display: true,
            text: "Suhu (°C)",
            color: textColor,
            font: { size: 10 },
          },
          ticks: {
            color: textColor,
            callback: (value) => `${value}°`,
          },
          grid: {
            color: gridColor,
            drawBorder: false,
          },
        },
        yRain: {
          type: "linear",
          display: true,
          position: "right",
          min: 0,
          max: 100,
          title: {
            display: true,
            text: "Peluang Hujan (%)",
            color: textColor,
            font: { size: 10 },
          },
          ticks: {
            color: textColor,
            callback: (value) => `${value}%`,
          },
          grid: { display: false },
        },
      },
    },
  });
}

function updateChartColors() {
  if (forecastChartInstance) {
    const isDark = document.documentElement.classList.contains("dark");
    const textColor = isDark ? "#94a3b8" : "#64748b";
    const gridColor = isDark ? "#334155" : "#f1f5f9";

    forecastChartInstance.options.plugins.tooltip.backgroundColor = isDark
      ? "#1e293b"
      : "#ffffff";
    forecastChartInstance.options.plugins.tooltip.titleColor = isDark
      ? "#f8fafc"
      : "#0f172a";
    forecastChartInstance.options.plugins.tooltip.bodyColor = isDark
      ? "#cbd5e1"
      : "#334155";
    forecastChartInstance.options.plugins.tooltip.borderColor = isDark
      ? "#334155"
      : "#e2e8f0";

    forecastChartInstance.options.scales.x.ticks.color = textColor;
    forecastChartInstance.options.scales.yTemp.ticks.color = textColor;
    forecastChartInstance.options.scales.yTemp.grid.color = gridColor;
    forecastChartInstance.options.scales.yTemp.title.color = textColor;
    forecastChartInstance.options.scales.yRain.ticks.color = textColor;
    forecastChartInstance.options.scales.yRain.title.color = textColor;

    forecastChartInstance.data.datasets[0].backgroundColor = isDark
      ? "rgba(56, 189, 248, 0.25)"
      : "rgba(56, 189, 248, 0.35)";

    forecastChartInstance.update();
  }
}

function formatTime(isoString) {
  if (!isoString) return "--:--";
  return new Date(isoString).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getUVDescription(uv) {
  if (uv <= 2) return "Rendah";
  if (uv <= 5) return "Sedang";
  if (uv <= 7) return "Tinggi";
  return "Extrem";
}

function updateAQIBadge(aqi) {
  const badge = document.getElementById("aqiBadge");
  const status = document.getElementById("aqiStatus");
  const advice = document.getElementById("aqiAdvice");

  if (typeof aqi !== "number") {
    badge.className =
      "inline-block px-4 py-2 rounded-xl text-white font-bold text-lg mb-2 bg-gray-400";
    status.textContent = "Data Tidak Tersedia";
    advice.textContent = "Informasi sensor udara sedang dalam perbaikan.";
    return;
  }

  if (aqi <= 50) {
    badge.className =
      "inline-block px-4 py-2 rounded-xl text-white font-bold text-lg mb-2 bg-emerald-500";
    status.textContent = "Baik";
    advice.textContent = "Udara sangat bersih dan segar.";
  } else if (aqi <= 100) {
    badge.className =
      "inline-block px-4 py-2 rounded-xl text-white font-bold text-lg mb-2 bg-yellow-500";
    status.textContent = "Sedang";
    advice.textContent =
      "Kelompok sensitif sebaiknya membatasi aktivitas luar.";
  } else if (aqi <= 150) {
    badge.className =
      "inline-block px-4 py-2 rounded-xl text-white font-bold text-lg mb-2 bg-orange-500";
    status.textContent = "Kurang Sehat";
    advice.textContent = "Gunakan masker jika beraktivitas di luar rumah.";
  } else {
    badge.className =
      "inline-block px-4 py-2 rounded-xl text-white font-bold text-lg mb-2 bg-red-600";
    status.textContent = "Sangat Buruk";
    advice.textContent = "Hindari aktivitas di luar rumah!";
  }
}

function escapeHtml(str) {
  if (!str) return "";
  return str.replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[m],
  );
}

function showStatus(text, isError = false) {
  statusMessage.classList.remove("hidden");
  statusText.textContent = text;
  statusText.className = isError
    ? "text-red-500 font-medium"
    : "text-slate-500 dark:text-slate-400";
}

function hideStatus() {
  statusMessage.classList.add("hidden");
  dashboard.classList.remove("hidden");
}
