let config = { url: '', key: '' };
let currentList = '';

function getRoweUrlStorageKey() {
    return (window.ProfileStore && typeof window.ProfileStore.getRoweApiUrlKey === 'function')
        ? window.ProfileStore.getRoweApiUrlKey()
        : 'roweApiUrl';
}

function getRoweKeyStorageKey() {
    return (window.ProfileStore && typeof window.ProfileStore.getRoweApiKeyKey === 'function')
        ? window.ProfileStore.getRoweApiKeyKey()
        : 'roweApiKey';
}

window.onload = () => {
    const savedUrl = localStorage.getItem(getRoweUrlStorageKey());
    const savedKey = localStorage.getItem(getRoweKeyStorageKey());

    if (savedUrl && savedKey) {
        config.url = savedUrl.replace(/\/$/, '');
        config.key = savedKey;
        document.getElementById('apiUrl').value = config.url;
        document.getElementById('apiKey').value = config.key;

        loadLists();
    } else {
        showSettings();
    }
};

function switchView(viewId) {
    document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
    document.getElementById(viewId).classList.add('active');
    document.getElementById('error-msg').innerText = '';
}

function showSettings() {
    document.querySelectorAll('.list-btn').forEach(btn => btn.classList.remove('active'));
    currentList = '';
    switchView('settingsView');
    document.body.classList.add('mobile-detail-active');
}

function goBackToSidebar() {
    document.body.classList.remove('mobile-detail-active');
    document.querySelectorAll('.list-btn').forEach(btn => btn.classList.remove('active'));
    currentList = '';

    if (window.innerWidth > 768) {
        switchView('welcomeView');
    }
}

function saveSettings() {
    const url = document.getElementById('apiUrl').value.trim();
    const key = document.getElementById('apiKey').value.trim();

    if (!url || !key) {
        document.getElementById('error-msg').innerText = 'Both URL and Key are required.';
        return;
    }

    config.url = url.replace(/\/$/, '');
    config.key = key;
    localStorage.setItem(getRoweUrlStorageKey(), config.url);
    localStorage.setItem(getRoweKeyStorageKey(), config.key);

    goBackToSidebar();
    loadLists();
}

async function apiCall(endpoint, method = 'GET', body = null) {
    const headers = { 'x-api-key': config.key };
    let url = `${config.url}/${endpoint}`;
    let options = { method, headers };

    if (method === 'GET' && body) {
        const params = new URLSearchParams(body).toString();
        url += `?${params}`;
    } else if (body) {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
    }

    try {
        const res = await fetch(url, options);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP Error ${res.status}`);
        return data;
    } catch (err) {
        await showThemedAlert({ title: 'API Error', message: err.message });
        throw err;
    }
}

async function loadLists() {
    const container = document.getElementById('sidebarLists');
    container.innerHTML = '<div class="sidebar-empty">Loading lists...</div>';

    try {
        const data = await apiCall('list/getlists');
        container.innerHTML = '';

        if (!data.lists || data.lists.length === 0) {
            container.innerHTML = '<div class="sidebar-empty">No lists found.</div>';
            return;
        }

        data.lists.forEach(listName => {
            const btn = document.createElement('button');
            btn.className = `list-btn ${currentList === listName ? 'active' : ''}`;
            btn.innerHTML = `
                ${listName}
                <svg viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"></polyline></svg>
            `;
            btn.onclick = () => selectList(listName);
            container.appendChild(btn);
        });
    } catch (err) {
        container.innerHTML = '<div class="sidebar-empty" style="color:var(--danger-color)">Error loading lists.</div>';
    }
}

async function selectList(listName) {
    currentList = listName;
    document.getElementById('currentListTitle').innerText = listName;

    document.querySelectorAll('.list-btn').forEach(btn => {
        btn.classList.remove('active');
        if (btn.innerText.trim() === listName) btn.classList.add('active');
    });

    switchView('listView');
    document.body.classList.add('mobile-detail-active');

    loadItems();
}

async function createList() {
    const input = document.getElementById('newListName');
    const listName = input.value.trim();
    if (!listName) return;

    try {
        await apiCall('list/createlist', 'POST', { list: listName });
        input.value = '';
        await loadLists();
        selectList(listName);
    } catch (err) {}
}

async function deleteCurrentList() {
    if (!(await showThemedConfirm({ title: 'Delete List', message: `Are you sure you want to completely delete the list "${currentList}"?`, confirmText: 'Delete', danger: true }))) return;

    try {
        await apiCall('list/deletelist', 'DELETE', { list: currentList });
        goBackToSidebar();
        loadLists();
    } catch (err) {}
}

async function loadItems() {
    const container = document.getElementById('itemsContainer');
    container.innerHTML = '<div class="empty-state">Loading items...</div>';

    try {
        const data = await apiCall('list/getitems', 'GET', { list: currentList });
        container.innerHTML = '';

        if (!data.items || data.items.length === 0) {
            container.innerHTML = '<div class="empty-state">This list is empty.</div>';
            return;
        }

        data.items.forEach(item => {
            const isCompleted = item.status === 'completed';
            const div = document.createElement('div');
            div.className = `task-item ${isCompleted ? 'completed' : ''}`;

            div.innerHTML = `
                <div class="task-content" onclick="toggleItemStatus('${item.name.replace(/'/g, "\\'")}', '${item.status}')">
                    <div class="task-checkbox">
                        <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>
                    </div>
                    <span>${item.name}</span>
                </div>
                <button class="delete-btn" onclick="deleteItem('${item.name.replace(/'/g, "\\'")}')">
                    <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            `;
            container.appendChild(div);
        });
    } catch (err) {}
}

async function addItem() {
    const input = document.getElementById('newItemName');
    const itemName = input.value.trim();
    if (!itemName) return;

    try {
        await apiCall('list/add', 'POST', { list: currentList, item: itemName });
        input.value = '';
        loadItems();
    } catch (err) {}
}

async function toggleItemStatus(itemName, currentStatus) {
    const newStatus = currentStatus === 'completed' ? 'pending' : 'completed';
    try {
        await apiCall('list/update', 'PUT', { list: currentList, item: itemName, status: newStatus });
        loadItems();
    } catch (err) {}
}

async function deleteItem(itemName) {
    if (!(await showThemedConfirm({ title: 'Delete Item', message: `Delete "${itemName}"?`, confirmText: 'Delete', danger: true }))) return;
    try {
        await apiCall('list/delete', 'DELETE', { list: currentList, item: itemName });
        loadItems();
        loadLists();
    } catch (err) {}
}
