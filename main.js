const message = document.getElementById("message");
let latestLoad = 0;

// Format the point count for labels and totals.
function pointText(number) {
    return number + (number === 1 ? " point" : " points");
}

// Append a child with plain text and return the element so the caller can configure it.
function addText(parent, tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.appendChild(element);
    return element;
}

// Send an HTTP request and pass the response text to onSuccess when the server returns 200.
// A body carries form-encoded fields. GET and DELETE callers pass null.
function request(method, url, body, onSuccess, onFailure) {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    if (body !== null) {
        xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
    }
    function fail(text) {
        message.textContent = text;
        if (onFailure) onFailure();
    }
    // onload runs for error responses too. Use the HTTP status to choose the callback.
    xhr.onload = function() {
        if (xhr.status === 200) onSuccess(xhr.responseText);
        else fail(xhr.responseText || "Could not load the tracker.");
    };
    // A connection failure has no server message to display.
    xhr.onerror = function() {
        fail("Could not reach the tracker. Start the server and open http://localhost:3000.");
    };
    xhr.send(body);
}

// Disable the control while its change is pending. On success, show the reply and run
// afterSave if supplied. On failure, undo lets the caller restore the control's previous value.
function saveChange(method, url, body, control, afterSave, undo) {
    control.disabled = true;
    request(method, url, body, function(text) {
        control.disabled = false;
        message.textContent = text;
        if (afterSave) afterSave();
    }, function() {
        control.disabled = false;
        if (undo) undo();
    });
}

// Put the record name in the URL and reload the lists after the server confirms deletion.
function removeRecord(path, name, button) {
    saveChange("DELETE", path + "?name=" + encodeURIComponent(name), null, button, loadTracker);
}

// Replace the chore table with rows from the latest load. Each row gets its own assignee
// selector and a Remove button bound to that chore's name.
function showChores(chores, total, roommates) {
    const rows = document.getElementById("chore-rows");
    rows.textContent = "";
    document.getElementById("chore-summary").textContent = chores.length
        ? pointText(total) + " available to share this week."
        : "No chores yet. Add one above.";
    for (const chore of chores) {
        const row = rows.insertRow();
        row.insertCell().textContent = chore.name;
        row.insertCell().textContent = pointText(chore.points);
        row.insertCell().appendChild(createAssigneeSelect(chore, roommates));
        const button = addText(row.insertCell(), "button", "Remove");
        button.className = "remove-button";
        button.setAttribute("aria-label", "Remove " + chore.name);
        button.onclick = function() { removeRecord("/chore", chore.name, button); };
    }
}

// Rebuild the roster and removal dropdown from the same roommate list so their names agree.
function showRoommates(roommates) {
    const rows = document.getElementById("roommate-rows");
    const select = document.getElementById("roommate-to-remove");
    rows.textContent = "";
    select.textContent = "";
    addText(select, "option", "Choose a roommate").value = "";
    // An empty roster has no valid removal target. Disable both controls until someone is added.
    select.disabled = roommates.length === 0;
    document.getElementById("remove-roommate-button").disabled = select.disabled;
    if (roommates.length === 0) {
        const cell = rows.insertRow().insertCell();
        cell.colSpan = 2;
        cell.textContent = "No roommates yet.";
    }
    for (const person of roommates) {
        const row = rows.insertRow();
        row.insertCell().textContent = person.name;
        row.insertCell().textContent = pointText(person.points);
        addText(select, "option", person.name).value = person.name;
    }
}

// Build a card for each roommate using the chores and point totals grouped by loadTracker().
function showWeekly(roommates, total) {
    const summary = document.getElementById("weekly-summary");
    const list = document.getElementById("assignments");
    list.textContent = "";
    if (roommates.length === 0) {
        summary.textContent = "Add a roommate to start sharing chores.";
    } else if (total === 0) {
        summary.textContent = "No chores yet. Add one on the Manage Chores page.";
    } else if (roommates.every(person => person.points === roommates[0].points)) {
        summary.textContent = roommates.length === 1
            ? roommates[0].name + " has " + pointText(total) + " this week."
            : "Everyone has an even share of " + pointText(roommates[0].points) + " this week.";
    } else {
        summary.textContent = "The household has " + pointText(total) + " to share this week.";
    }
    // Keep roommates with zero chores visible so the weekly view still shows the whole roster.
    for (const person of roommates) {
        const card = document.createElement("article");
        card.className = "assignment-card";
        list.appendChild(card);
        addText(card, "h2", person.name + " — " + pointText(person.points));
        if (person.chores.length === 0) {
            addText(card, "p", "No chores assigned.");
            continue;
        }
        const tasks = document.createElement("ul");
        card.appendChild(tasks);
        for (const chore of person.chores) {
            const item = document.createElement("li");
            tasks.appendChild(item);
            const label = document.createElement("label");
            item.appendChild(label);
            const box = document.createElement("input");
            box.type = "checkbox";
            // Restore the checkbox from SQLite's completion flag whenever the cards are rebuilt.
            box.checked = chore.done === 1;
            label.appendChild(box);
            addText(label, "span", " " + chore.name + " — " + pointText(chore.points));
            // A toggle sends the chore name and its new done value. The box already shows the change,
            // so success needs no redraw. A failed save flips the box back.
            box.onchange = function() {
                const body = "name=" + encodeURIComponent(chore.name) + "&done=" + (box.checked ? "1" : "0");
                saveChange("PUT", "/chore", body, box, null, function() { box.checked = !box.checked; });
            };
            item.appendChild(createAssigneeSelect(chore, roommates));
        }
    }
}

// Fetch both lists, group chores by saved owner, then render the current page.
// The points calculated here are display totals. The server handles assignment decisions.
function loadTracker() {
    const loadNumber = ++latestLoad;
    request("GET", "/tracker", null, function(text) {
        // If two edits finish close together, only display the newest list.
        if (loadNumber !== latestLoad) return;
        const { roommates, chores } = JSON.parse(text);
        let total = 0;
        // Start fresh for each load so rendering the same data twice cannot count points twice.
        for (const person of roommates) {
            person.chores = [];
            person.points = 0;
        }
        // Every chore counts toward the household total, including unassigned and completed chores.
        // A roommate gets credit only when their name matches the owner saved on the chore.
        for (const chore of chores) {
            total += chore.points;
            const owner = roommates.find(person => person.name === chore.roommate);
            if (owner) {
                owner.chores.push(chore);
                owner.points += chore.points;
            }
        }
        // All three pages share this script. Their distinct container IDs select the appropriate renderer.
        if (document.getElementById("assignments")) showWeekly(roommates, total);
        if (document.getElementById("chore-rows")) showChores(chores, total, roommates);
        if (document.getElementById("roommate-rows")) showRoommates(roommates);
    });
}

// Attach a submit handler to a form when it exists on this page. The caller supplies its method and path.
function connectForm(id, method, path) {
    const form = document.getElementById(id);
    if (!form) return;
    form.onsubmit = function(event) {
        // Keep the page open while the request runs. For DELETE, removeRecord puts the name in the URL.
        event.preventDefault();
        const name = form.elements.namedItem("name").value;
        const button = form.querySelector('input[type="submit"]');
        if (method === "DELETE") {
            removeRecord(path, name, button);
            return;
        }
        // Encode each value separately so spaces and characters like & survive form decoding.
        let body = "name=" + encodeURIComponent(name);
        const points = form.elements.namedItem("points");
        if (points) body += "&points=" + encodeURIComponent(points.value);
        saveChange(method, path, body, button, function() {
            // The write returns a confirmation message. Fetch the updated rows before redrawing the table.
            form.reset();
            loadTracker();
        });
    };
}

// Build the owner dropdown used in both the chore table and the weekly cards.
function createAssigneeSelect(chore, roommates) {
    const select = document.createElement("select");
    select.className = "assign-select";
    select.setAttribute("aria-label", "Assign " + chore.name);

    // Include the empty option only for a chore that currently has no owner.
    if (!chore.roommate) {
        const empty = addText(select, "option", "Unassigned");
        empty.value = "";
    }
    for (const person of roommates) {
        addText(select, "option", person.name).value = person.name;
    }

    select.value = chore.roommate || "";
    select.disabled = roommates.length === 0;

    // Sending roommate selects the server's owner-update branch. Reload on success so both
    // roommates' totals reflect the move. Restore the saved selection if the update fails.
    select.onchange = function() {
        const body = "name=" + encodeURIComponent(chore.name)
            + "&roommate=" + encodeURIComponent(select.value);
        saveChange("PUT", "/chore", body, select, loadTracker, function() {
            select.value = chore.roommate || "";
        });
    };
    return select;
}



// Connect the forms available on this page, then load fresh records each time the page is shown.
connectForm("chore-form", "POST", "/chore");
connectForm("roommate-form", "POST", "/roommate");
connectForm("remove-roommate-form", "DELETE", "/roommate");
window.addEventListener("pageshow", loadTracker);
