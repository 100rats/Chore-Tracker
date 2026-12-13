import http from "node:http";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Resolve the database path relative to server.js so the same household opens from any working directory.
const db = new DatabaseSync(new URL("tracker.db", import.meta.url));

// Run work() inside one SQLite write transaction and return its result.
// If a later assignment update throws, roll back the earlier writes from this edit too.
function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = work();
        db.exec("COMMIT");
        return result;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

// Seed the example household only when its table is missing. An empty roster can be a saved user choice.
transaction(() => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE name = 'Roommates'").all();
    if (tables.length === 0) {
        db.exec(fs.readFileSync(new URL("starter.sql", import.meta.url), "utf8"));
    }
});

// Return two arrays of row objects. The assignment loop relies on this sort order:
// roommates by name, chores by descending points, with equal-point chores ordered by rowid.
function readTracker() {
    return {
        roommates: db.prepare("SELECT name FROM Roommates ORDER BY name").all(),
        chores: db.prepare("SELECT * FROM Chores ORDER BY points DESC, rowid").all()
    };
}

// Redistribute the workload after a chore or roommate is added or removed.
// The running point totals exist only during this calculation. Each chore's owner is saved in SQLite.
function divideChores() {
    const { roommates, chores } = readTracker();
    // Start each roommate's total with the work they have already completed.
    for (const person of roommates) {
        person.points = 0;
        for (const chore of chores) {
            if (chore.done && chore.roommate === person.name) {
                person.points += chore.points;
            }
        }
    }

    const assign = db.prepare("UPDATE Chores SET roommate = ? WHERE name = ?");
    for (const chore of chores) {
        // Keep completed work with its owner while that person is still on the roster.
        // A chore whose owner has left goes through assignment again, even if it is marked done.
        let owner = roommates.find(person => person.name === chore.roommate);
        if (chore.done && owner) continue;

        // Start with the current owner and switch only for a lower total. This preserves an owner
        // who is tied for lowest. For a new chore, the first roommate tied for lowest wins.
        for (const person of roommates) {
            if (!owner || person.points < owner.points) owner = person;
        }
        // Count this chore before choosing the next owner. With an empty roster, store NULL.
        if (owner) owner.points += chore.points;
        assign.run(owner ? owner.name : null, chore.name);
    }
}

// Apply one edit using decoded form or query fields. Return [HTTP status, message] to save().
function changeRecord(method, path, fields) {
    const isChore = path === "/chore";
    const table = isChore ? "Chores" : "Roommates";
    const label = isChore ? "Chore" : "Roommate";
    // Names identify records within each table. Trim outside spaces before checking or saving a name.
    const name = (fields.get("name") || "").trim();
    if (!name) return [400, "Enter a " + label.toLowerCase() + " name."];

    if (method === "PUT") {
        // A roommate field selects manual assignment. An empty value clears the owner;
        // a nonempty value must match a roommate. Use the spelling returned by the database.
        if (fields.has("roommate")) {
            const roommate = (fields.get("roommate") || "").trim();
            let assigned = null;
            if (roommate) {
                const exists = db.prepare("SELECT name FROM Roommates WHERE name = ?").get(roommate);
                if (!exists) return [404, "Roommate not found."];
                assigned = exists.name;
            }
            // Bind the owner and chore name to the SQL placeholders. A manual edit affects this chore only.
            const result = db.prepare("UPDATE Chores SET roommate = ? WHERE name = ?")
                .run(assigned, name);
            if (!result.changes) return [404, "Chore not found."];
            return [200, assigned ? `${name} assigned to ${assigned}.` : `${name} unassigned.`];
        }

        // The checkbox sends done as text. Store 0 or 1 on the named chore and keep its owner and points.
        const done = fields.get("done");
        if (done !== "0" && done !== "1") return [400, "Choose a valid completion status."];
        const result = db.prepare("UPDATE Chores SET done = ? WHERE name = ?").run(Number(done), name);
        if (!result.changes) return [404, "Chore not found."];
        return [200, "Chore updated."];
    }

    if (method === "POST") {
        // Check for a duplicate in the selected table before inserting the new record.
        const matches = db.prepare("SELECT name FROM " + table + " WHERE name = ?").all(name);
        if (matches.length > 0) return [400, label + " already exists."];
        if (isChore) {
            // Form fields arrive as strings. Convert points before checking the whole-number range.
            const points = Number(fields.get("points"));
            if (!Number.isInteger(points) || points < 1 || points > 5) {
                return [400, "Choose a point value from 1 to 5."];
            }
            db.prepare("INSERT INTO Chores (name, points) VALUES (?, ?)").run(name, points);
        } else {
            db.prepare("INSERT INTO Roommates (name) VALUES (?)").run(name);
        }
    } else {
        // The router reaches this branch for DELETE. Removing a roommate leaves their chores available.
        const result = db.prepare("DELETE FROM " + table + " WHERE name = ?").run(name);
        if (!result.changes) return [404, label + " not found."];
    }

    // Both PUT branches return above. Additions and removals rebalance the whole roster here,
    // so an unfinished chore assigned by hand may move after the next addition or removal.
    divideChores();
    return [200, label + (method === "POST" ? " added." : " removed.")];
}

// Finish the response with its status and content type. Write routes use the default plain text.
function reply(response, status, body, type = "text/plain") {
    response.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
    response.end(body);
}

// Commit the edit before sending its confirmation. An unexpected database failure returns HTTP 500.
function save(request, response, path, fields) {
    try {
        const [status, message] = transaction(() => changeRecord(request.method, path, fields));
        reply(response, status, message);
    } catch (error) {
        console.error(error);
        reply(response, 500, "Could not save the change.");
    }
}

// Map public page and asset paths to the files this server serves.
const files = {
    "/": ["index.html", "text/html"],
    "/index.html": ["index.html", "text/html"],
    "/chores.html": ["chores.html", "text/html"],
    "/roommates.html": ["roommates.html", "text/html"],
    "/styles.css": ["styles.css", "text/css"],
    "/buttons.css": ["buttons.css", "text/css"],
    "/main.js": ["main.js", "text/javascript"]
};

// Dispatch each request by method and path. The URL object also exposes decoded query fields.
const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost:3000");
    const path = url.pathname;
    if (request.method === "GET" && files[path]) {
        const [filename, type] = files[path];
        fs.readFile(new URL(filename, import.meta.url), (error, data) => {
            if (error) reply(response, 500, "Could not load the page.");
            else reply(response, 200, data, type);
        });
        return;
    }
    // Return both tables as JSON so the browser can rebuild any of the three pages.
    if (request.method === "GET" && path === "/tracker") {
        try {
            reply(response, 200, JSON.stringify(readTracker()), "application/json");
        } catch (error) {
            console.error(error);
            reply(response, 500, "Could not load the tracker.");
        }
        return;
    }
    if (path === "/chore" || path === "/roommate") {
        // DELETE identifies its record in the query string, for example /roommate?name=Riley.
        if (request.method === "DELETE") {
            save(request, response, path, url.searchParams);
            return;
        }
        if (request.method === "POST" || (request.method === "PUT" && path === "/chore")) {
            // A form body can arrive in chunks. Decode its fields and start the edit only after the end event.
            let body = "";
            request.setEncoding("utf8");
            request.on("data", chunk => { body += chunk; });
            request.on("end", () => save(request, response, path, new URLSearchParams(body)));
            return;
        }
    }
    reply(response, 404, "Page not found.");
});

server.listen(3000, () => console.log("Open http://localhost:3000"));
