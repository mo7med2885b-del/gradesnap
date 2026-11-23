package com.gradesnap.app

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.Firebase
import com.google.firebase.FirebaseNetworkException
import com.google.firebase.auth.FirebaseAuthInvalidCredentialsException
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.google.firebase.auth.FirebaseAuthWeakPasswordException
import com.google.firebase.auth.UserProfileChangeRequest
import com.google.firebase.auth.auth
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

// Same tokens as the web onboarding (onboarding.css).
private val OInk = Color(0xFF0F1115)
private val OFrame = Color(0xFF1C1C1E)
private val OMuted = Color(0xFF6B7280)
private val OPage = Color(0xFFE7F0FB)
private val OField = Color(0xFFF5F7FB)
private val OLilac = Color(0xFFE7E0F7)
private val OMint = Color(0xFFDFF1E3)
private val OCream = Color(0xFFF8F0D4)
private val OSky = Color(0xFFDCEBFB)
private val ODanger = Color(0xFFB42318)
private val OPill = RoundedCornerShape(999.dp)
private val OCard = RoundedCornerShape(26.dp)

private val LANGUAGES = listOf("English", "Arabic", "French", "Swahili", "Hindi", "Spanish", "Portuguese", "Urdu", "Bengali", "Hausa", "Yoruba", "Amharic")
private val ROLES = listOf("Class teacher", "Subject teacher", "Head of department", "Tutor", "Teaching assistant")
private val SUBJECTS = listOf("Maths", "Science", "English", "Languages", "Social studies", "Other")

private enum class Step(val label: String) { ACCOUNT("Account"), PROFILE("About you"), CLASS("Your class"), DONE("Ready") }

/** Google account chooser, then Firebase sign-in: the same Google account is the same teacher on the web. */
private suspend fun googleSignIn(ctx: android.content.Context): com.google.firebase.auth.FirebaseUser {
    val option = com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
        .Builder(ctx.getString(R.string.default_web_client_id)).build()
    val request = androidx.credentials.GetCredentialRequest.Builder().addCredentialOption(option).build()
    val result = androidx.credentials.CredentialManager.create(ctx).getCredential(ctx, request)
    val cred = result.credential
    if (cred is androidx.credentials.CustomCredential &&
        cred.type == com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
    ) {
        val google = com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.createFrom(cred.data)
        val fb = com.google.firebase.auth.GoogleAuthProvider.getCredential(google.idToken, null)
        return Firebase.auth.signInWithCredential(fb).await().user ?: error("Google sign-in failed")
    }
    error("Google sign-in failed")
}

private fun friendlyError(e: Throwable): String = when (e) {
    is androidx.credentials.exceptions.GetCredentialCancellationException -> "Sign-in was cancelled."
    is androidx.credentials.exceptions.NoCredentialException -> "No Google account on this phone. Add one in Settings, then try again."
    is FirebaseAuthUserCollisionException -> "That email already has an account. Choose \"Sign in\" instead."
    is FirebaseAuthWeakPasswordException -> "Use a password with at least 6 characters."
    is FirebaseAuthInvalidCredentialsException -> "Email or password is not right."
    is FirebaseNetworkException -> "No connection. Check your internet and try again."
    else -> e.message ?: "Something went wrong. Please try again."
}

/**
 * Phone version of the web onboarding. Writes the same Firestore documents (teachers/{uid}, classes/{uid}_main,
 * students), so a teacher can sign up on the phone and open the same class on the web, or the other way round.
 */
@Composable
fun OnboardingScreen(
    signedInEmail: String?,
    onFinished: (TeacherClass) -> Unit,
    onSampleClass: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var step by remember { mutableStateOf(if (signedInEmail != null) Step.PROFILE else Step.ACCOUNT) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var signUp by remember { mutableStateOf(true) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    var name by remember { mutableStateOf(Firebase.auth.currentUser?.displayName.orEmpty()) }
    var role by remember { mutableStateOf(ROLES[0]) }
    var school by remember { mutableStateOf("") }
    var grade by remember { mutableStateOf("Grade 5") }
    var subject by remember { mutableStateOf(SUBJECTS[0]) }
    var language by remember { mutableStateOf("English") }

    var className by remember { mutableStateOf("") }
    var students by remember { mutableStateOf(listOf(RosterStudent("", "", "", "English"))) }
    var pasteMode by remember { mutableStateOf(false) }
    var pasteText by remember { mutableStateOf("") }
    var saved by remember { mutableStateOf<TeacherClass?>(null) }

    fun run(block: suspend () -> Unit) {
        scope.launch {
            busy = true; error = null
            runCatching { block() }.onFailure { error = friendlyError(it) }
            busy = false
        }
    }

    Column(
        Modifier.fillMaxSize().background(OPage).statusBarsPadding().navigationBarsPadding().imePadding()
            .verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Dark brand card (web: left panel)
        Surface(shape = OCard, color = OFrame, modifier = Modifier.fillMaxWidth()) {
            Row(Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Image(painterResource(R.drawable.logo_mark), contentDescription = "GradeSnap", modifier = Modifier.size(36.dp).clip(RoundedCornerShape(11.dp)))
                        Text("GradeSnap", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    }
                    Text("Grade the stack tonight. Reach every parent tomorrow.", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 19.sp, lineHeight = 24.sp)
                }
                Image(painterResource(R.drawable.art_grading), contentDescription = null, modifier = Modifier.size(96.dp).clip(RoundedCornerShape(18.dp)))
            }
        }

        // Step chips (web: ob-steps)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Step.entries.forEach { s ->
                val done = s.ordinal < step.ordinal
                val current = s == step
                Surface(
                    shape = OPill,
                    color = when { current -> OInk; done -> OMint; else -> Color.White },
                    modifier = Modifier.weight(1f)
                ) {
                    Row(Modifier.padding(vertical = 7.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                        if (done) Icon(Icons.Rounded.Check, contentDescription = null, tint = Color(0xFF14532D), modifier = Modifier.size(13.dp))
                        Text(
                            if (done) " ${s.label}" else s.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
                            color = when { current -> Color.White; done -> Color(0xFF14532D); else -> OMuted }, maxLines = 1
                        )
                    }
                }
            }
        }

        Surface(shape = OCard, color = Color.White, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                error?.let {
                    Surface(shape = RoundedCornerShape(14.dp), color = Color(0xFFFDECEA), modifier = Modifier.fillMaxWidth()) {
                        Text(it, color = ODanger, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(12.dp))
                    }
                }

                when (step) {
                    Step.ACCOUNT -> {
                        Title(if (signUp) "Create your account" else "Welcome back", "One account for phone and web.")
                        GhostPill("Continue with Google", Icons.Rounded.AccountCircle, enabled = !busy) {
                            run {
                                val user = googleSignIn(ctx)
                                if (name.isBlank()) name = user.displayName.orEmpty()
                                val existing = TeacherRepo.load(user.uid)
                                if (existing != null) onFinished(existing) else step = Step.PROFILE
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Box(Modifier.weight(1f).height(1.dp).background(Color(0xFFE6E9EF)))
                            Text("or email", fontSize = 12.sp, color = OMuted)
                            Box(Modifier.weight(1f).height(1.dp).background(Color(0xFFE6E9EF)))
                        }
                        Field("Email", email, { email = it }, Icons.Rounded.Mail, keyboard = KeyboardType.Email)
                        Field("Password", password, { password = it }, Icons.Rounded.Lock, keyboard = KeyboardType.Password, secret = true,
                            placeholder = if (signUp) "At least 6 characters" else "Your password")
                        PrimaryPill(if (signUp) "Create account" else "Sign in", busy = busy,
                            enabled = !busy && Regex("\\S+@\\S+\\.\\S+").matches(email.trim()) && password.length >= 6) {
                            run {
                                val auth = Firebase.auth
                                val user = if (signUp) auth.createUserWithEmailAndPassword(email.trim(), password).await().user
                                else auth.signInWithEmailAndPassword(email.trim(), password).await().user
                                val existing = user?.let { TeacherRepo.load(it.uid) }
                                if (existing != null) onFinished(existing) else step = Step.PROFILE
                            }
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                            Text(if (signUp) "Already have an account? " else "New to GradeSnap? ", fontSize = 13.sp, color = OMuted)
                            Text(
                                if (signUp) "Sign in" else "Create an account", fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                color = Color(0xFF1F5685), modifier = Modifier.clickable { signUp = !signUp; error = null }
                            )
                        }
                        GhostPill("Try a sample class, no sign-up", Icons.Rounded.School, enabled = !busy) {
                            run { Firebase.auth.signInAnonymously().await(); onSampleClass() }
                        }
                    }

                    Step.PROFILE -> {
                        Title("Tell us about you", "This sets up your gradebook and the default language for parent reports.")
                        Field("Your name", name, { name = it }, Icons.Rounded.Person, placeholder = "e.g. Ms. Wanjiru Kamau")
                        Picker("Role", role, ROLES) { role = it }
                        Field("School", school, { school = it }, Icons.Rounded.School, placeholder = "School name")
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Box(Modifier.weight(1f)) { Field("Grade / year", grade, { grade = it }, null, placeholder = "e.g. Grade 5") }
                            Box(Modifier.weight(1f)) { Picker("Subject", subject, SUBJECTS) { subject = it } }
                        }
                        Picker("Most parents read reports in", language, LANGUAGES) { lang ->
                            language = lang
                            students = students.map { if (it.firstName.isBlank()) it.copy(parentLanguage = lang) else it }
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            PrimaryPill("Continue", trailing = Icons.Rounded.ArrowForward,
                                enabled = name.isNotBlank() && school.isNotBlank() && grade.isNotBlank()) { error = null; step = Step.CLASS }
                        }
                    }

                    Step.CLASS -> {
                        Title("Add your class", "Add each student and the language their parents read. You can paste a list.")
                        Field("Class name", className, { className = it }, null, placeholder = "$grade $subject — Room 3")
                        val valid = students.filter { it.firstName.isNotBlank() }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.Groups, contentDescription = null, tint = OMuted, modifier = Modifier.size(15.dp))
                            Text("  Students (${valid.size})", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = OMuted, modifier = Modifier.weight(1f))
                            Text(if (pasteMode) "Type them instead" else "Paste a list", fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                color = Color(0xFF1F5685), modifier = Modifier.clickable { pasteMode = !pasteMode })
                        }
                        if (pasteMode) {
                            TextField(
                                value = pasteText, onValueChange = { pasteText = it },
                                placeholder = { Text("One per line:\nAmina Hassan, Arabic\nJuma Ochieng", color = OMuted) },
                                minLines = 5, shape = RoundedCornerShape(14.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth()
                            )
                            SecondaryPill("Add these students", Icons.Rounded.Add, enabled = pasteText.isNotBlank()) {
                                val parsed = TeacherRepo.parseRoster(pasteText, language)
                                if (parsed.isEmpty()) error = "No names found. Put one student per line, like: Amina Hassan, Arabic"
                                else { students = students.filter { it.firstName.isNotBlank() } + parsed; pasteText = ""; pasteMode = false; error = null }
                            }
                        } else {
                            students.forEachIndexed { i, s ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Box(Modifier.weight(1f)) { SmallField(s.firstName, "First name") { v -> students = students.toMutableList().also { it[i] = s.copy(firstName = v) } } }
                                    Box(Modifier.weight(1f)) { SmallField(s.lastName, "Last name") { v -> students = students.toMutableList().also { it[i] = s.copy(lastName = v) } } }
                                    IconButton(
                                        onClick = { students = if (students.size > 1) students.filterIndexed { idx, _ -> idx != i } else listOf(RosterStudent("", "", "", language)) },
                                        modifier = Modifier.size(44.dp).clip(RoundedCornerShape(14.dp)).background(OField)
                                    ) { Icon(Icons.Rounded.Delete, contentDescription = "Remove student ${i + 1}", tint = OMuted, modifier = Modifier.size(18.dp)) }
                                }
                                Picker(null, s.parentLanguage, LANGUAGES) { lang -> students = students.toMutableList().also { it[i] = s.copy(parentLanguage = lang) } }
                            }
                            SecondaryPill("Add student", Icons.Rounded.Add) { students = students + RosterStudent("", "", "", language) }
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            GhostPill("Back", Icons.Rounded.ArrowBack, fill = false, enabled = !busy) { step = Step.PROFILE }
                            PrimaryPill("Save class", busy = busy, leading = Icons.Rounded.Check, enabled = !busy && valid.isNotEmpty()) {
                                run {
                                    val user = Firebase.auth.currentUser ?: error("Your session ended. Please sign in again.")
                                    if (name.isNotBlank() && user.displayName != name.trim()) {
                                        user.updateProfile(UserProfileChangeRequest.Builder().setDisplayName(name.trim()).build()).await()
                                    }
                                    saved = TeacherRepo.saveOnboarding(
                                        user.uid,
                                        TeacherProfile(name.trim(), role, school.trim(), grade.trim(), subject, language, "",
                                            className.trim().ifBlank { "${grade.trim()} $subject" }),
                                        valid.map { it.copy(firstName = it.firstName.trim(), lastName = it.lastName.trim()) }
                                    )
                                    step = Step.DONE
                                }
                            }
                        }
                    }

                    Step.DONE -> {
                        val s = saved ?: return@Column
                        Box(Modifier.size(58.dp).clip(RoundedCornerShape(20.dp)).background(OMint), contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Check, contentDescription = null, tint = Color(0xFF14532D), modifier = Modifier.size(26.dp))
                        }
                        Title("Your class is ready", "${s.profile.className} · ${s.students.size} student${if (s.students.size == 1) "" else "s"}")
                        SummaryRow(Icons.Rounded.CloudDone, "Saved in Cloud Firestore: open it on the web too", OSky)
                        SummaryRow(Icons.Rounded.Memory, "Worksheets are graded on this phone with Gemini Nano", OLilac)
                        SummaryRow(Icons.Rounded.Translate, "Parent reports default to ${s.profile.defaultParentLanguage}", OMint)
                        PrimaryPill("Open my class", trailing = Icons.Rounded.ArrowForward, modifier = Modifier.fillMaxWidth()) { onFinished(s) }
                    }
                }
            }
        }
        Text(
            "Firebase AI Logic · Authentication · Cloud Firestore · App Check",
            fontSize = 11.sp, color = OMuted, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )
    }
}

@Composable
private fun Title(title: String, sub: String) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = OInk, lineHeight = 28.sp)
        Text(sub, fontSize = 13.5.sp, color = OMuted, lineHeight = 19.sp)
    }
}

@Composable
private fun fieldColors() = TextFieldDefaults.colors(
    focusedContainerColor = Color.White, unfocusedContainerColor = OField, disabledContainerColor = OField,
    focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent,
    cursorColor = OInk
)

@Composable
private fun Field(
    label: String, value: String, onChange: (String) -> Unit, icon: ImageVector?,
    placeholder: String = "", keyboard: KeyboardType = KeyboardType.Text, secret: Boolean = false
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = OMuted)
        TextField(
            value = value, onValueChange = onChange, singleLine = true,
            placeholder = { Text(placeholder, color = Color(0xFF9CA3AF)) },
            leadingIcon = icon?.let { { Icon(it, contentDescription = null, tint = OMuted, modifier = Modifier.size(18.dp)) } },
            visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
            keyboardOptions = KeyboardOptions(keyboardType = keyboard),
            shape = RoundedCornerShape(14.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth()
        )
    }
}

@Composable
private fun SmallField(value: String, placeholder: String, onChange: (String) -> Unit) {
    TextField(
        value = value, onValueChange = onChange, singleLine = true,
        placeholder = { Text(placeholder, color = Color(0xFF9CA3AF), fontSize = 14.sp) },
        shape = RoundedCornerShape(14.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth()
    )
}

@Composable
private fun Picker(label: String?, value: String, options: List<String>, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        label?.let { Text(it, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = OMuted) }
        Box {
            Row(
                Modifier.fillMaxWidth().height(52.dp).clip(RoundedCornerShape(14.dp)).background(OField)
                    .clickable { open = true }.padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(value, fontSize = 15.sp, color = OInk, modifier = Modifier.weight(1f))
                Icon(Icons.Rounded.ExpandMore, contentDescription = null, tint = OMuted)
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEach { o -> DropdownMenuItem(text = { Text(o) }, onClick = { onPick(o); open = false }) }
            }
        }
    }
}

@Composable
private fun PrimaryPill(
    text: String, busy: Boolean = false, enabled: Boolean = true, leading: ImageVector? = null, trailing: ImageVector? = null,
    modifier: Modifier = Modifier, onClick: () -> Unit
) {
    Button(
        onClick = onClick, enabled = enabled, shape = OPill,
        colors = ButtonDefaults.buttonColors(containerColor = OInk, contentColor = Color.White, disabledContainerColor = Color(0xFFBFC3CA)),
        modifier = modifier.height(50.dp), contentPadding = PaddingValues(horizontal = 22.dp)
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(16.dp), color = Color.White, strokeWidth = 2.dp)
        else leading?.let { Icon(it, contentDescription = null, modifier = Modifier.size(17.dp)) }
        if (busy || leading != null) Spacer(Modifier.width(8.dp))
        Text(text, fontWeight = FontWeight.Bold, fontSize = 15.sp)
        trailing?.let { Spacer(Modifier.width(8.dp)); Icon(it, contentDescription = null, modifier = Modifier.size(17.dp)) }
    }
}

@Composable
private fun SecondaryPill(text: String, icon: ImageVector, enabled: Boolean = true, onClick: () -> Unit) {
    Button(
        onClick = onClick, enabled = enabled, shape = OPill,
        colors = ButtonDefaults.buttonColors(containerColor = OSky, contentColor = Color(0xFF1F5685)),
        modifier = Modifier.fillMaxWidth().height(48.dp)
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(17.dp)); Spacer(Modifier.width(6.dp))
        Text(text, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun GhostPill(text: String, icon: ImageVector, fill: Boolean = true, enabled: Boolean = true, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick, enabled = enabled, shape = OPill,
        border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFE6E9EF)),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = OInk),
        modifier = (if (fill) Modifier.fillMaxWidth() else Modifier).height(50.dp)
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(17.dp)); Spacer(Modifier.width(8.dp))
        Text(text, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SummaryRow(icon: ImageVector, text: String, bg: Color) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(bg).padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Icon(icon, contentDescription = null, tint = OInk, modifier = Modifier.size(18.dp))
        Text(text, fontSize = 13.5.sp, color = OInk)
    }
}

@Suppress("unused")
private val keepCircle = CircleShape
