package com.gradesnap.app

import com.google.firebase.Firebase
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.firestore
import kotlinx.coroutines.tasks.await

/** Same shape as the web app's teacherProfile.ts, so a class made on one platform opens on the other. */
data class TeacherProfile(
    val displayName: String,
    val role: String,
    val school: String,
    val grade: String,
    val subject: String,
    val defaultParentLanguage: String,
    val classId: String,
    val className: String
)

data class RosterStudent(
    val id: String,
    val firstName: String,
    val lastName: String,
    val parentLanguage: String,
    val avatar: String? = null
) {
    val fullName get() = listOf(firstName, lastName).filter { it.isNotBlank() }.joinToString(" ")
}

data class TeacherClass(val profile: TeacherProfile, val students: List<RosterStudent>)

object TeacherRepo {
    private val db get() = Firebase.firestore

    fun mainClassId(uid: String) = "${uid}_main"

    /** The teacher's saved profile and roster, or null if setup was never finished (on any platform). */
    suspend fun load(uid: String): TeacherClass? {
        val snap = db.collection("teachers").document(uid).get().await()
        if (!snap.exists()) return null
        val classId = snap.getString("classId") ?: return null
        val profile = TeacherProfile(
            displayName = snap.getString("displayName").orEmpty(),
            role = snap.getString("role").orEmpty(),
            school = snap.getString("school").orEmpty(),
            grade = snap.getString("grade").orEmpty(),
            subject = snap.getString("subject").orEmpty(),
            defaultParentLanguage = snap.getString("defaultParentLanguage") ?: "English",
            classId = classId,
            className = snap.getString("className").orEmpty()
        )
        val students = db.collection("classes").document(classId).collection("students").get().await()
            .documents.map {
                RosterStudent(
                    id = it.id,
                    firstName = it.getString("firstName").orEmpty(),
                    lastName = it.getString("lastName").orEmpty(),
                    parentLanguage = it.getString("parentLanguage") ?: profile.defaultParentLanguage,
                    avatar = it.getString("avatar")?.takeIf { a -> a.isNotBlank() }
                )
            }.sortedBy { it.firstName.lowercase() }
        return TeacherClass(profile, students)
    }

    /** Profile, class and roster in one atomic batch (works offline; Firestore syncs later). */
    suspend fun saveOnboarding(uid: String, profile: TeacherProfile, students: List<RosterStudent>): TeacherClass {
        val classId = mainClassId(uid)
        val batch = db.batch()
        batch.set(
            db.collection("classes").document(classId),
            mapOf(
                "ownerUid" to uid,
                "name" to profile.className,
                "grade" to profile.grade,
                "subject" to profile.subject,
                "defaultParentLanguage" to profile.defaultParentLanguage,
                "createdAt" to FieldValue.serverTimestamp()
            )
        )
        val saved = students.mapIndexed { i, s ->
            val id = "s" + (i + 1).toString().padStart(2, '0')
            val avatar = AVATAR_IDS[i % AVATAR_IDS.size]
            batch.set(
                db.collection("classes").document(classId).collection("students").document(id),
                mapOf("firstName" to s.firstName, "lastName" to s.lastName, "parentLanguage" to s.parentLanguage, "avatar" to avatar)
            )
            s.copy(id = id, avatar = avatar)
        }
        val full = profile.copy(classId = classId)
        batch.set(
            db.collection("teachers").document(uid),
            mapOf(
                "displayName" to full.displayName,
                "role" to full.role,
                "school" to full.school,
                "grade" to full.grade,
                "subject" to full.subject,
                "defaultParentLanguage" to full.defaultParentLanguage,
                "classId" to full.classId,
                "className" to full.className,
                "onboardedAt" to FieldValue.serverTimestamp()
            )
        )
        batch.commit().await()
        return TeacherClass(full, saved)
    }

    /** "Amina Hassan, Arabic" per line (also tabs/semicolons), same rules as the web paste box. */
    fun parseRoster(text: String, defaultLanguage: String): List<RosterStudent> =
        text.lines().map { it.trim() }.filter { it.isNotEmpty() }.mapNotNull { line ->
            val parts = line.split(',', '\t', ';').map { it.trim() }
            val words = parts.getOrElse(0) { "" }.split(Regex("\\s+")).filter { it.isNotBlank() }
            val first = words.firstOrNull() ?: return@mapNotNull null
            RosterStudent("", first, words.drop(1).joinToString(" "), parts.getOrNull(1)?.takeIf { it.isNotBlank() } ?: defaultLanguage)
        }
}
